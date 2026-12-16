// =============================================================
// Recordatorios: busca citas que empiezan pronto y todavía no tienen
// recordatorio, y le manda a cada clienta la plantilla aprobada.
// =============================================================
import { obtenerConversacion } from "./conversacion.ts";
import { type Cliente, leer } from "./db.ts";
import { alertar } from "./alertas.ts";

const DIAS_SEMANA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES_LARGOS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export type EnviarPlantilla = (
  phoneNumberId: string, para: string, plantilla: string, idioma: string, parametros: string[],
) => Promise<string | boolean | null>;

export function fechaYHora(iso: string, zona: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zona, weekday: "short", year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "2-digit", hour12: true,
    }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]),
  );
  const local = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day)));
  const fecha = `${DIAS_SEMANA[local.getUTCDay()]} ${Number(p.day)} de ${MESES_LARGOS[Number(p.month) - 1]}`;
  const hora = `${p.hour}:${p.minute} ${p.dayPeriod === "AM" ? "a.m." : "p.m."}`;
  return { fecha, hora };
}

export async function mandarRecordatorios(
  db: Cliente, enviarPlantilla: EnviarPlantilla, ahora = new Date(),
): Promise<{ enviados: number; fallidos: number }> {
  let enviados = 0, fallidos = 0;
  const salones = await leer(db.from("salones").select("*"));

  for (const salon of salones) {
    if (!salon.whatsapp_phone_number_id || !salon.horas_recordatorio) continue;
    const limite = new Date(ahora.getTime() + salon.horas_recordatorio * 3_600_000);
    const haceUnaHora = new Date(ahora.getTime() - 3_600_000);

    const citas = await leer(
      db.from("citas").select("*")
        .eq("salon_id", salon.id)
        .in("estado", ["pendiente", "confirmada"])
        .is("recordatorio_enviado_en", null)
        .gte("inicio", ahora.toISOString())
        .lte("inicio", limite.toISOString())
        .lt("creado_en", haceUnaHora.toISOString()), // si la acaba de agendar, no hace falta recordarle
    );

    let fallidosSalon = 0;
    for (const cita of citas) {
      try {
        const [clienta] = await leer(db.from("clientas").select("nombre, telefono").eq("id", cita.clienta_id));
        const [servicio] = await leer(db.from("servicios").select("nombre").eq("id", cita.servicio_id));
        const [estilista] = await leer(db.from("estilistas").select("nombre").eq("id", cita.estilista_id));
        const { fecha, hora } = fechaYHora(cita.inicio, salon.zona_horaria);
        const nombre = clienta.nombre?.trim().split(" ")[0] || "de nuevo";
        const parametros = [nombre, servicio.nombre, estilista.nombre.split(" ")[0], fecha, hora];

        const ok = await enviarPlantilla(
          salon.whatsapp_phone_number_id, clienta.telefono, salon.plantilla_recordatorio, salon.idioma_plantilla, parametros,
        );
        if (!ok) { fallidos++; fallidosSalon++; continue; }

        await db.from("citas").update({ recordatorio_enviado_en: ahora.toISOString() }).eq("id", cita.id);
        // Se guarda en la conversación para que el agente sepa de qué habla la clienta si responde
        const conv = await obtenerConversacion(db, salon.id, clienta.telefono);
        await db.from("mensajes").insert({
          conversacion_id: conv.id,
          rol: "agente",
          texto: `Hola ${parametros[0]}, te recordamos tu cita de ${parametros[1]} con ${parametros[2]} el ${fecha} a las ${hora}.\n\nSi necesitas cambiarla o cancelarla, responde a este mensaje.`,
        });
        enviados++;
      } catch (e) {
        fallidos++; fallidosSalon++;
        console.error("Error en recordatorio de la cita", cita.id, (e as Error).message);
      }
    }
    if (fallidosSalon) {
      await alertar(db, salon.id, "recordatorios",
        `${fallidosSalon} recordatorio(s) no se pudieron mandar. Revisa que la plantilla "${salon.plantilla_recordatorio}" siga aprobada en Meta.`, ahora);
    }
  }
  return { enviados, fallidos };
}
