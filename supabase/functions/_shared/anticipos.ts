// =============================================================
// Anticipos: la cita se aparta en cuanto la clienta la pide. Si el
// anticipo no llega:
// - una vez al día (entre 9 a.m. y 10 p.m.) se le recuerda;
// - al llegar la fecha límite, el horario se libera y se le avisa.
// Si la clienta ya mandó un comprobante y el personal no ha contestado,
// no se le recuerda ni se libera (lo decide el personal).
// Corre cada hora junto con los recordatorios de cita.
// =============================================================
import { obtenerConversacion } from "./conversacion.ts";
import { type Cliente, leer } from "./db.ts";
import type { Mensajero } from "./mensajeria.ts";
import type { Calendario } from "./calendario.ts";
import { cancelarCitaInterna } from "./agente.ts";
import { fechaYHora } from "./recordatorios.ts";
import { personalConAvisos } from "./personal.ts";
import { alertar } from "./alertas.ts";

const HORA_PRIMER_RECORDATORIO = 9;  // 9 a.m.
const HORA_ULTIMO_RECORDATORIO = 21; // a más tardar 9:59 p.m.
const HORAS_ENTRE_RECORDATORIOS = 23;

const horaDelDia = (ahora: Date, zona: string) =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: zona, hour: "numeric", hourCycle: "h23" }).format(ahora));
const enUnaLinea = (t: string) => t.replace(/\s+/g, " ").trim().slice(0, 900);

/** Texto a la clienta; si no ha escrito en 24 h, va con la plantilla de avisos. Se guarda en su conversación. */
async function escribirleAClienta(
  db: Cliente, mensajero: Mensajero, salon: Record<string, any>, clienta: Record<string, any>, texto: string,
): Promise<boolean> {
  let id = await mensajero.texto(salon.whatsapp_phone_number_id, clienta.telefono, texto);
  if (!id) {
    id = await mensajero.plantilla(salon.whatsapp_phone_number_id, clienta.telefono, salon.plantilla_aviso_cita,
      salon.idioma_plantilla, [clienta.nombre?.trim().split(" ")[0] || "hermosa", enUnaLinea(texto)]);
  }
  if (!id) return false;
  const conv = await obtenerConversacion(db, salon.id, clienta.telefono);
  await db.from("mensajes").insert({ conversacion_id: conv.id, rol: "agente", texto });
  return true;
}

export async function revisarAnticipos(
  db: Cliente, mensajero: Mensajero, calendario: Calendario | null, ahora = new Date(),
): Promise<{ recordados: number; liberados: number; fallidos: number }> {
  let recordados = 0, liberados = 0, fallidos = 0;
  const salones = await leer(db.from("salones").select("*"));

  for (const salon of salones) {
    if (!salon.whatsapp_phone_number_id || !salon.anticipo_monto || !salon.dias_limite_anticipo) continue;
    const citas = await leer(
      db.from("citas").select("*")
        .eq("salon_id", salon.id)
        .in("estado", ["pendiente", "confirmada"])
        .eq("anticipo", "sin_pagar")
        .not("anticipo_limite", "is", null)
        .gte("inicio", ahora.toISOString()),
    );
    const hora = horaDelDia(ahora, salon.zona_horaria);
    let fallidosSalon = 0;

    for (const cita of citas) {
      try {
        const [clienta] = await leer(db.from("clientas").select("nombre, telefono").eq("id", cita.clienta_id));
        const [servicio] = await leer(db.from("servicios").select("nombre").eq("id", cita.servicio_id));
        const conv = await obtenerConversacion(db, salon.id, clienta.telefono);
        // ¿Ya mandó comprobante y el personal no ha contestado? Eso lo decide el personal
        const [consultaAbierta] = await leer(
          db.from("consultas").select("id").eq("conversacion_id", conv.id).eq("estado", "pendiente").limit(1),
        );
        if (consultaAbierta) continue;

        const nombre = clienta.nombre?.trim().split(" ")[0] || "hermosa";
        const { fecha, hora: horaCita } = fechaYHora(cita.inicio, salon.zona_horaria);

        if (new Date(cita.anticipo_limite).getTime() <= ahora.getTime()) {
          // Se venció el plazo: se libera el horario
          await cancelarCitaInterna({ db, salonId: salon.id, ahora, calendario }, cita);
          await db.from("citas").update({ notas: [cita.notas, "Liberada: no llegó el anticipo a tiempo."].filter(Boolean).join("\n") })
            .eq("id", cita.id);
          const texto = `Hola ${nombre} 💕 Como no recibimos tu anticipo a tiempo, liberamos tu horario de ${servicio.nombre} del ${fecha} a las ${horaCita}. Si todavía quieres venir, escríbeme y con gusto te busco un nuevo lugar ✨`;
          if (!(await escribirleAClienta(db, mensajero, salon, clienta, texto))) { fallidos++; fallidosSalon++; }
          // Aviso al personal (si no ha escrito en 24 h, Meta no lo deja pasar y no pasa nada)
          for (const p of await personalConAvisos(db, salon.id)) {
            await mensajero.texto(salon.whatsapp_phone_number_id, p.telefono_whatsapp,
              `🗓️ Liberé la cita de ${clienta.nombre ?? "una clienta"} (${servicio.nombre}, ${fecha} a las ${horaCita}) porque no llegó el anticipo a tiempo.`);
          }
          liberados++;
          continue;
        }

        // Recordatorio diario (no el mismo día en que agendó)
        if (hora < HORA_PRIMER_RECORDATORIO || hora > HORA_ULTIMO_RECORDATORIO) continue;
        const ultimo = new Date(cita.anticipo_recordado_en ?? cita.creado_en).getTime();
        if (ahora.getTime() - ultimo < HORAS_ENTRE_RECORDATORIOS * 3_600_000) continue;

        const limite = fechaYHora(cita.anticipo_limite, salon.zona_horaria);
        const texto = `Hola ${nombre} 💕 Te recuerdo que tu cita de ${servicio.nombre} el ${fecha} a las ${horaCita} está apartada. Para confirmarla, manda tu anticipo de $${Number(salon.anticipo_monto)} antes del ${limite.fecha} a las ${limite.hora}; si no, el horario se libera. Cuando lo hagas, mándame tu comprobante por aquí ✨`;
        if (await escribirleAClienta(db, mensajero, salon, clienta, texto)) {
          await db.from("citas").update({ anticipo_recordado_en: ahora.toISOString() }).eq("id", cita.id);
          recordados++;
        } else { fallidos++; fallidosSalon++; }
      } catch (e) {
        fallidos++; fallidosSalon++;
        console.error("Error revisando el anticipo de la cita", cita.id, (e as Error).message);
      }
    }
    if (fallidosSalon) {
      await alertar(db, salon.id, "anticipos",
        `${fallidosSalon} aviso(s) de anticipo no se pudieron mandar. Revisa que la plantilla "${salon.plantilla_aviso_cita}" siga aprobada en Meta.`, ahora);
    }
  }
  return { recordados, liberados, fallidos };
}
