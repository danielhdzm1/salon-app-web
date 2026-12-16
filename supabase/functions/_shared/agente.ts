// =============================================================
// Agente: conversa con la clienta usando Claude y herramientas.
// Claude decide QUÉ decir; las herramientas (y el motor) deciden
// qué horarios existen y guardan las citas.
// =============================================================
import { agruparEnVentanas, aMinutos, buscarHorarios, describirRegla, horarioDisponible } from "./agenda.ts";
import { cargarDatos, reglaDeFila } from "./cargar.ts";
import { type Cliente, type Fila, leer } from "./db.ts";
import type { Calendario } from "./calendario.ts";
import type { Mensajero } from "./mensajeria.ts";
import { enlaceLargo, enlaceTemporal } from "./archivos.ts";
import { alertar } from "./alertas.ts";


export interface Contexto {
  db: Cliente;
  salonId: string;
  clientaId: string;
  conversacionId: string;
  ahora: Date;
  calendario?: Calendario; // si no hay, las citas no se copian a Google Calendar
  // manda una consulta al personal (con la foto de la clienta, si se indica)
  consultar?: (conversacionId: string, pregunta: string, adjunto?: { path: string; mime: string }) => Promise<string>;
  mensajero?: Mensajero;    // para mandar fotos de ejemplo a la clienta
  phoneNumberId?: string;
}

/** Fotos que mandó la clienta (por ejemplo, diseños de referencia) en los últimos 30 días. */
async function fotosDeLaClienta(db: Cliente, salonId: string, clientaId: string): Promise<string[]> {
  const convs = await leer(db.from("conversaciones").select("id").eq("salon_id", salonId).eq("clienta_id", clientaId));
  if (!convs.length) return [];
  const desde = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const fotos = await leer(db.from("mensajes").select("adjunto_path, adjunto_mime, creado_en")
    .in("conversacion_id", convs.map((c) => c.id)).eq("rol", "clienta").gte("creado_en", desde)
    .order("creado_en", { ascending: true }));
  return fotos.filter((f) => f.adjunto_path && String(f.adjunto_mime ?? "").startsWith("image/")).map((f) => f.adjunto_path);
}

/** Texto de la cita en el calendario, con enlaces a las fotos de referencia de la clienta. */
// deno-lint-ignore no-explicit-any
async function descripcionDeCita(db: Cliente, cita: any, nombreEstilista: string, clienta: any) {
  let texto = `Estilista: ${nombreEstilista}\nClienta: ${clienta.nombre ?? "(sin nombre)"}\nTeléfono: ${clienta.telefono}\nAgendada por el agente de WhatsApp.`;
  const enlaces: string[] = [];
  for (const ruta of (await fotosDeLaClienta(db, cita.salon_id, cita.clienta_id)).slice(-10)) {
    const enlace = await enlaceLargo(db, ruta);
    if (enlace) enlaces.push(enlace);
  }
  if (enlaces.length) {
    texto += `\n\n📷 Fotos de referencia que mandó la clienta:\n` + enlaces.map((e, i) => `Foto ${i + 1}: ${e}`).join("\n");
  }
  return texto;
}

/**
 * La clienta mandó una foto: se agrega a sus próximas citas en el calendario,
 * para que la estilista vea la referencia del diseño.
 */
export async function actualizarFotosEnCalendario(ctx: { db: Cliente; calendario?: Calendario | null }, salonId: string, clientaId: string) {
  if (!ctx.calendario?.actualizarDescripcion) return;
  const { db } = ctx;
  const citas = await leer(db.from("citas").select("*").eq("salon_id", salonId).eq("clienta_id", clientaId)
    .in("estado", ["pendiente", "confirmada"]).gte("inicio", new Date().toISOString()));
  for (const cita of citas.filter((c) => c.google_event_id)) {
    try {
      const [estilista] = await leer(db.from("estilistas").select("nombre, google_calendar_id").eq("id", cita.estilista_id));
      const [clienta] = await leer(db.from("clientas").select("nombre, telefono").eq("id", clientaId));
      if (!estilista?.google_calendar_id || !clienta) continue;
      await ctx.calendario.actualizarDescripcion(estilista.google_calendar_id, cita.google_event_id,
        await descripcionDeCita(db, cita, estilista.nombre, clienta));
    } catch (e) {
      console.error("No se pudo agregar la foto a la cita del calendario:", (e as Error).message);
    }
  }
}

/** Copia una cita al calendario de Google de su estilista. Si falla, la cita sigue válida. */
export async function copiarACalendario(ctx: { db: Cliente; calendario?: Calendario }, citaId: string) {
  if (!ctx.calendario) return;
  let salonId: string | undefined;
  try {
    const { db } = ctx;
    const [cita] = await leer(db.from("citas").select("*").eq("id", citaId));
    salonId = cita.salon_id;
    const [estilista] = await leer(db.from("estilistas").select("nombre, google_calendar_id").eq("id", cita.estilista_id));
    if (!estilista?.google_calendar_id) return;
    const [servicio] = await leer(db.from("servicios").select("nombre").eq("id", cita.servicio_id));
    const [clienta] = await leer(db.from("clientas").select("nombre, telefono").eq("id", cita.clienta_id));
    const eventoId = await ctx.calendario.crearEvento(estilista.google_calendar_id, {
      // El nombre de la estilista va primero: así se distingue aunque todas compartan un solo calendario
      titulo: `${String(estilista.nombre).split(" ")[0]} · ${servicio.nombre} – ${clienta.nombre ?? clienta.telefono}`,
      descripcion: await descripcionDeCita(db, cita, estilista.nombre, clienta),
      inicio: cita.inicio,
      fin: cita.fin,
    });
    await db.from("citas").update({ google_event_id: eventoId }).eq("id", citaId);
  } catch (e) {
    await alertar(ctx.db, salonId, "calendario",
      `Una cita no se pudo copiar a Google Calendar (sí quedó agendada). Error: ${(e as Error).message.slice(0, 200)}`);
  }
}

/** Borra del calendario de Google el evento de una cita cancelada. */
export async function borrarDeCalendario(
  ctx: { db: Cliente; calendario?: Calendario }, cita: { estilista_id: string; google_event_id: string | null; salon_id?: string },
) {
  if (!ctx.calendario || !cita.google_event_id) return;
  try {
    const [estilista] = await leer(ctx.db.from("estilistas").select("google_calendar_id").eq("id", cita.estilista_id));
    if (estilista?.google_calendar_id) await ctx.calendario.borrarEvento(estilista.google_calendar_id, cita.google_event_id);
  } catch (e) {
    await alertar(ctx.db, cita.salon_id, "calendario",
      `Una cita cancelada o movida no se pudo quitar de Google Calendar; bórrala a mano. Error: ${(e as Error).message.slice(0, 200)}`);
  }
}

export interface MensajeClaude {
  role: "user" | "assistant";
  // deno-lint-ignore no-explicit-any
  content: string | any[];
}

/** Función que llama a la API de Claude. Se inyecta para poder probar sin internet. */
// deno-lint-ignore no-explicit-any
export type LlamarClaude = (cuerpo: Record<string, any>) => Promise<any>;

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

export function fechaLocal(fecha: Date, zona: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zona, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(fecha);
}

export function describirFecha(fechaISO: string): string {
  const [y, m, d] = fechaISO.split("-").map(Number);
  const dia = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DIAS[dia]} ${d} ${MESES[m - 1]} ${y}`;
}

export function horaLocal(iso: string, zona: string): string {
  return new Intl.DateTimeFormat("es-MX", { timeZone: zona, hour: "numeric", minute: "2-digit", hour12: true })
    .format(new Date(iso));
}

/** "lunes 7 dic 2026 = 2026-12-07" para los próximos días (para que el modelo no calcule fechas). */
export function proximosDias(ahora: Date, zona: string, dias: number): string[] {
  return Array.from({ length: dias }, (_, i) => {
    const f = fechaLocal(new Date(ahora.getTime() + i * 86_400_000), zona);
    return `${describirFecha(f)} = ${f}`;
  });
}

// ---------- Instrucciones (system prompt) armadas con los datos del salón ----------

/**
 * Reglas base del agente de clientas. Se exportan para que el asistente de la dueña
 * las conozca y le avise si una instrucción nueva choca con alguna.
 */
// deno-lint-ignore no-explicit-any
export function reglasBaseAgente(salon: any): string {
  return `- Usa solo la información de estas instrucciones y lo que regresen las herramientas. Nunca inventes precios, servicios, horarios ni políticas.
- Para ofrecer horarios usa siempre la herramienta buscar_horarios y ofrece solo lo que regrese. Cada vez que vayas a ofrecer horarios, búscalos de nuevo en ese momento: nunca repitas horarios de mensajes anteriores, porque la agenda cambia. Cada ventana es un rango de horas en las que la cita puede empezar.
${salon.ofrecer_horarios
    ? `- CÓMO OFRECER HORARIOS: en cuanto sepas qué servicio quiere la clienta (y no ha dicho un día), busca de inmediato con buscar_horarios desde hoy hasta 13 días después, en una sola llamada (fecha y hasta). Mándale los días con lugar (los primeros 7) y, de cada día, sus rangos de "horarios" tal cual, explicando que puede llegar a cualquier hora dentro de esos rangos (por ejemplo: "*Miércoles 23:* de 8:00 a.m. a 4:30 p.m."). No inventes ni recortes rangos. NUNCA le preguntes qué día ni a qué hora quiere venir sin antes mandarle los horarios. Si ella menciona un día, búscalo y mándale los rangos de ese día. Cuando elija una hora, búscala con buscar_horarios de ese día: si está dentro de horas_de_inicio de alguna opción, está libre; dile que sí hay lugar y sigue con lo que falte para agendar, sin volver a mandarle la lista. Si ya no está libre, dile cuáles son los horarios más cercanos. Esta regla manda aunque un mensaje anterior (tuyo o del personal) diga otra cosa.`
    : "- Para ofrecer horarios, pregúntale qué día prefiere y busca ese día con buscar_horarios."}
${salon.mostrar_estilistas
    ? "- Antes de crear una cita, confirma con la clienta el servicio, la estilista, el día y la hora, y pide su nombre si no lo sabes."
    : "- NO menciones nombres de estilistas ni dejes que la clienta elija con quién: tú eliges la estilista (la de la primera opción disponible a esa hora) sin decírselo. Antes de crear una cita, confirma con la clienta el servicio, el día y la hora, y pide su nombre si no lo sabes."}
- Para cambiar una cita de día, hora o estilista: usa ver_citas_clienta para obtener su cita_id, busca horarios con buscar_horarios pasando cita_a_mover_id, confirma con la clienta y usa mover_cita. Nunca la canceles para crear otra.
- Si no puedes resolver algo con esta información (un precio que no está, un servicio o diseño especial, un comprobante de pago, una queja, o la clienta pide hablar con una persona), usa consultar_personal con una pregunta clara y completa. Dile a la clienta que lo vas a consultar y que le confirmas en cuanto tengas respuesta. Nunca inventes la respuesta mientras esperas.
- Los mensajes que empiezan con [Nota interna del sistema] son instrucciones para ti; la clienta no los ve.
- Los mensajes que empiezan con [Mensaje interno del personal] son respuestas del personal del salón a tus consultas; la clienta NO los ve. Con esa información, escríbele a la clienta con tus palabras y continúa tú (por ejemplo, terminar de agendar). Si el personal pide un dato, pregúntaselo a la clienta y, cuando conteste, usa consultar_personal otra vez con su respuesta.
- Escribe mensajes cortos, como en WhatsApp. Usa el formato de WhatsApp: *negritas* con un solo asterisco y listas con guion. Nunca uses **, # ni tablas.
- Nunca escribas nombres de herramientas ni datos técnicos en tus mensajes. Para hacer algo, usa la herramienta.
- Nunca le hables a la clienta del sistema, de las herramientas ni de cómo hiciste cambios anteriores. No te disculpes por procesos internos; solo ayúdala con lo que pide ahora.
- Si lo que pide la clienta parece contradecirse, pregúntale antes de hacer cualquier cambio.
${salon.anticipo_monto && salon.dias_limite_anticipo ? `- ANTICIPO: aparta la cita con crear_cita en cuanto tengas servicio, día, hora y nombre; NO esperes el anticipo ni el comprobante para agendar. Después, según lo que regrese crear_cita:
  · anticipo "pendiente": dile que su lugar quedó apartado, dale los datos para el anticipo y la fecha límite (pagar_antes_de), y avísale que si no se recibe para entonces el horario se libera.
  · anticipo "no_se_pide" (la cita es en menos de ${salon.dias_limite_anticipo} días): dile que no necesita anticipo y pídele que, si no puede venir, avise lo antes posible.
  Cuando mande su comprobante, consúltalo con el personal como siempre; la cita ya está apartada, no la vuelvas a crear.
` : ""}- Si la clienta manda una foto o un PDF, revísalo. Si es un comprobante de pago, no lo des por bueno tú: usa consultar_personal con los datos que veas (monto, fecha, banco, nombre) para que el personal lo confirme.
- Los mensajes que empiezan con "[Nota de voz]" son audios de la clienta ya pasados a texto. Respóndelos normal, por escrito, sin mencionar la transcripción. Si la transcripción tiene una palabra rara o algo no cuadra (un servicio o una hora que no existe), pregunta para confirmar en vez de adivinar. Si dice que no se pudo escuchar, pídele amablemente que lo repita o lo escriba.
- Si la clienta manda la foto de un diseño: si ya sabes qué servicio quiere (o lo dice junto con la foto) y en la lista hay un precio "con diseño" o que aplica a diseños de ese servicio, dale ese precio directo y sigue con los horarios, sin consultar. Usa consultar_personal con incluir_foto: true solo si no hay un precio que aplique, si el diseño parece algo fuera de lo normal (por ejemplo, otro servicio) o si la clienta pregunta algo que el precio no responde.`;
}

export async function construirInstrucciones(db: Cliente, salonId: string, ahora: Date): Promise<string> {
  const [salon] = await leer(db.from("salones").select("*").eq("id", salonId));
  const [servicios, estilistas] = await Promise.all([
    leer(db.from("servicios").select("*").eq("salon_id", salonId).eq("activo", true)),
    leer(db.from("estilistas").select("id, nombre").eq("salon_id", salonId).eq("activa", true)),
  ]);
  const asignaciones = await leer(
    db.from("servicios_estilista").select("servicio_id, estilista_id").in("servicio_id", servicios.map((s) => s.id)),
  );
  const nombre = (id: string) => estilistas.find((e) => e.id === id)?.nombre.split(" ")[0];
  const galeria = await leer(db.from("galeria").select("descripcion, servicio_id").eq("salon_id", salonId).eq("activa", true));
  const reglas = await leer(db.from("reglas").select("*").eq("salon_id", salonId).eq("activa", true));

  const lineasServicios = servicios
    .sort((a, b) => `${a.categoria}${a.nombre}`.localeCompare(`${b.categoria}${b.nombre}`))
    .map((s) => {
      const precio = s.precio !== null ? `$${Number(s.precio)}` : "sin precio fijo";
      const nota = s.nota_precio ? ` (${s.nota_precio})` : "";
      const ref = s.extra?.referencia ? ` [largo: ${s.extra.referencia}]` : "";
      const quien = asignaciones.filter((a) => a.servicio_id === s.id).map((a) => nombre(a.estilista_id))
        .filter(Boolean).join(", ");
      return `- [${s.categoria ?? "Otros"}] ${s.nombre}${ref}: ${precio}${nota}. Lo hacen: ${quien}. id=${s.id}`;
    });

  const zona = salon.zona_horaria;
  const hoy = fechaLocal(ahora, zona);
  const calendario = proximosDias(ahora, zona, 21);

  const politicas = [
    salon.anticipo_monto ? `Para confirmar una cita se pide un anticipo de $${Number(salon.anticipo_monto)}.` : null,
    salon.tolerancia_minutos ? `Tolerancia: ${salon.tolerancia_minutos} minutos.` : null,
    salon.horas_cancelacion
      ? `El anticipo no se devuelve si se cancela, no se asiste o se cambia la cita con menos de ${salon.horas_cancelacion} horas.`
      : null,
    // Reglas de agenda: el motor ya las aplica; aquí van para que el agente pueda explicarlas
    ...reglas.map((r) => r.nota?.trim() ||
      describirRegla(reglaDeFila(r), servicios.find((s) => s.id === r.servicio_id)?.nombre, nombre(r.estilista_id))),
  ].filter(Boolean);

  return `Eres el asistente de WhatsApp del salón ${salon.nombre}. Atiendes a las clientas, das información y agendas citas.

REGLAS
${reglasBaseAgente(salon)}

INSTRUCCIONES DEL SALÓN
Las dio la dueña y tienen prioridad sobre las reglas de arriba en cuanto a tono, saludos y cómo llevar la conversación (por ejemplo, cómo ofrecer horarios). Nunca pasan por encima de la disponibilidad real ni de las políticas de pago.
${salon.instrucciones_agente?.trim() || "(ninguna)"}

DATOS DEL SALÓN
- Nombre: ${salon.nombre}
- Dirección: ${salon.direccion ?? "no registrada"}
- Teléfono: ${salon.telefono ?? "no registrado"}

POLÍTICAS
${politicas.length ? politicas.map((p) => `- ${p}`).join("\n") : "- (ninguna registrada)"}

SERVICIOS
${lineasServicios.join("\n")}

ESTILISTAS
${estilistas.map((e) => `- ${e.nombre} id=${e.id}`).join("\n")}

GALERÍA DE EJEMPLOS (fotos de trabajos del salón; mándalas con enviar_ejemplos cuando pregunten cómo queda un servicio o pidan ideas)
${galeria.length ? galeria.slice(0, 40).map((g) => `- ${g.descripcion}`).join("\n") : "(vacía)"}

FECHA
Hoy es ${describirFecha(hoy)}, ${horaLocal(ahora.toISOString(), zona)}.
Calendario de los próximos días (usa estas fechas en las herramientas):
${calendario.join("\n")}`;
}


// ---------- Operaciones de citas (las usan el agente de clientas y el asistente del salón) ----------

export interface CtxCitas {
  db: Cliente;
  salonId: string;
  ahora: Date;
  calendario?: Calendario;
}

/** Agenda una cita revisando con el motor que el horario siga libre. */
export async function crearCitaInterna(
  c: CtxCitas,
  d: { clientaId: string; servicioId: string; estilistaId: string; fecha: string; hora: string; creadaPor: "agente" | "persona" },
) {
  const { config, citas } = await cargarDatos(c.db, c.salonId, d.fecha, c.calendario);
  const inicio = horarioDisponible(config, citas, {
    servicioId: d.servicioId, fecha: d.fecha, estilistaId: d.estilistaId, ahora: c.ahora.toISOString(),
  }, d.hora);
  if (!inicio) return { ok: false as const, motivo: "Ese horario no está disponible. Vuelve a buscar horarios." };
  const [servicio] = await leer(c.db.from("servicios").select("precio").eq("id", d.servicioId));
  // Anticipo: la cita se aparta ya; si faltan pocos días, no se pide
  const [salon] = await leer(c.db.from("salones").select("anticipo_monto, dias_limite_anticipo, zona_horaria").eq("id", c.salonId));
  let anticipo: Record<string, unknown> = {};
  let campos: Record<string, unknown> = {};
  if (d.creadaPor === "agente" && salon?.anticipo_monto && salon.dias_limite_anticipo) {
    const limite = new Date(new Date(inicio.iso).getTime() - salon.dias_limite_anticipo * 86_400_000);
    if (limite.getTime() <= c.ahora.getTime()) {
      campos = { anticipo: "no_aplica" };
      anticipo = { anticipo: "no_se_pide" };
    } else {
      campos = { anticipo: "sin_pagar", anticipo_limite: limite.toISOString() };
      anticipo = {
        anticipo: "pendiente", monto: Number(salon.anticipo_monto),
        pagar_antes_de: `${describirFecha(fechaLocal(limite, salon.zona_horaria)).replace(/ \d{4}$/, "")} a las ${horaLocal(limite.toISOString(), salon.zona_horaria)}`,
      };
    }
  }
  const { data, error } = await c.db.from("citas").insert({
    salon_id: c.salonId, clienta_id: d.clientaId, estilista_id: d.estilistaId, servicio_id: d.servicioId,
    inicio: inicio.iso, fin: inicio.isoFin, precio_acordado: servicio?.precio ?? null, creada_por: d.creadaPor, ...campos,
  }).select("id").single();
  if (error) return { ok: false as const, motivo: "Ese horario ya no está disponible. Vuelve a buscar horarios." };
  await copiarACalendario(c, data.id);
  return { ok: true as const, cita_id: data.id as string, fecha: d.fecha, hora: d.hora, duracion_minutos: inicio.duracionMinutos, ...anticipo };
}

/** Mueve una cita (día, hora o estilista) revisando con el motor, sin que estorbe consigo misma. */
export async function moverCitaInterna(c: CtxCitas, cita: Fila, fecha: string, hora: string, estilistaId?: string) {
  const nuevaEstilista = estilistaId ?? cita.estilista_id;
  const { config, citas: todas } = await cargarDatos(c.db, c.salonId, fecha, c.calendario);
  const inicio = horarioDisponible(config, todas.filter((x) => x.id !== cita.id), {
    servicioId: cita.servicio_id, fecha, estilistaId: nuevaEstilista, ahora: c.ahora.toISOString(),
  }, hora);
  if (!inicio) return { ok: false as const, motivo: "Ese horario no está disponible. Busca horarios con cita_a_mover_id." };
  const { error } = await c.db.from("citas")
    .update({ estilista_id: nuevaEstilista, inicio: inicio.iso, fin: inicio.isoFin, google_event_id: null })
    .eq("id", cita.id);
  if (error) return { ok: false as const, motivo: "Ese horario ya no está disponible. Vuelve a buscar horarios." };
  await borrarDeCalendario(c, { estilista_id: cita.estilista_id, google_event_id: cita.google_event_id, salon_id: cita.salon_id });
  await copiarACalendario(c, cita.id);
  return { ok: true as const, cita_id: cita.id as string, fecha, hora };
}

/** Cancela una cita y la quita del calendario. */
export async function cancelarCitaInterna(c: CtxCitas, cita: Fila) {
  await c.db.from("citas").update({ estado: "cancelada" }).eq("id", cita.id);
  await borrarDeCalendario(c, { estilista_id: cita.estilista_id, google_event_id: cita.google_event_id, salon_id: cita.salon_id });
}

// ---------- Herramientas ----------

export const HERRAMIENTAS = [
  {
    name: "buscar_horarios",
    description: "Busca horarios disponibles para un servicio en una fecha, o en varios días seguidos si pones 'hasta' (máximo 14 días). Regresa, por día y estilista, las ventanas de hora de inicio. Para ofrecer opciones de varios días, usa 'hasta' en una sola llamada.",
    input_schema: {
      type: "object",
      properties: {
        servicio_id: { type: "string" },
        fecha: { type: "string", description: "YYYY-MM-DD (primer día)" },
        hasta: { type: "string", description: "Opcional, YYYY-MM-DD: último día a revisar (máximo 14 días después de fecha)" },
        estilista_id: { type: "string", description: "Opcional: solo si la clienta pidió una estilista" },
        cita_a_mover_id: { type: "string", description: "Opcional: si se busca horario para mover una cita, su cita_id (así no estorba consigo misma)" },
      },
      required: ["servicio_id", "fecha"],
    },
  },
  {
    name: "crear_cita",
    description: "Agenda (aparta) una cita. Úsala en cuanto la clienta confirmó servicio, día y hora y sabes su nombre; no esperes el anticipo. Regresa si se pide anticipo y para cuándo.",
    input_schema: {
      type: "object",
      properties: {
        servicio_id: { type: "string" },
        estilista_id: { type: "string" },
        fecha: { type: "string", description: "YYYY-MM-DD" },
        hora: { type: "string", description: "HH:MM en formato de 24 horas, dentro de una ventana disponible" },
        nombre_clienta: { type: "string" },
      },
      required: ["servicio_id", "estilista_id", "fecha", "hora"],
    },
  },
  {
    name: "mover_cita",
    description: "Cambia el día, la hora o la estilista de una cita existente, en un solo paso. Úsala después de confirmar el nuevo horario con la clienta.",
    input_schema: {
      type: "object",
      properties: {
        cita_id: { type: "string" },
        fecha: { type: "string", description: "Nueva fecha YYYY-MM-DD" },
        hora: { type: "string", description: "Nueva hora HH:MM (24 horas), dentro de una ventana disponible" },
        estilista_id: { type: "string", description: "Opcional: nueva estilista. Si no se da, se queda la misma." },
      },
      required: ["cita_id", "fecha", "hora"],
    },
  },
  {
    name: "enviar_ejemplos",
    description: "Le manda a la clienta hasta 3 fotos de la galería de ejemplos del salón.",
    input_schema: {
      type: "object",
      properties: {
        servicio_id: { type: "string", description: "Opcional: fotos de este servicio" },
        busqueda: { type: "string", description: "Opcional: palabras para buscar en la descripción (ej. 'flores', 'french')" },
      },
    },
  },
  {
    name: "ver_citas_clienta",
    description: "Muestra las próximas citas activas de esta clienta (para consultarlas, cambiarlas o cancelarlas).",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "cancelar_cita",
    description: "Cancela una cita de esta clienta. Indica si pierde el anticipo por cancelar tarde.",
    input_schema: {
      type: "object",
      properties: { cita_id: { type: "string" } },
      required: ["cita_id"],
    },
  },
  {
    name: "consultar_personal",
    description: "Le manda una pregunta al personal del salón (ej. Lana) cuando no puedes resolver algo. La respuesta llegará después como [Mensaje interno del personal].",
    input_schema: {
      type: "object",
      properties: {
        pregunta: { type: "string", description: "Pregunta clara y completa, con el contexto necesario (servicio, fecha, lo que pidió la clienta)." },
        incluir_foto: { type: "boolean", description: "true para mandar junto con la consulta la última foto o PDF que envió la clienta" },
      },
      required: ["pregunta"],
    },
  },
];

// deno-lint-ignore no-explicit-any
export async function ejecutarHerramienta(nombre: string, entrada: any, ctx: Contexto): Promise<unknown> {
  const { db, salonId } = ctx;
  const fechaValida = (f: string) => /^\d{4}-\d{2}-\d{2}$/.test(f ?? "");

  switch (nombre) {
    case "buscar_horarios": {
      if (!fechaValida(entrada.fecha)) return { error: "Fecha inválida, usa YYYY-MM-DD" };
      // Nunca se busca en días que ya pasaron (a veces el modelo toma una fecha vieja del historial)
      if (ctx.ahora) {
        const [s0] = await leer(db.from("salones").select("zona_horaria").eq("id", salonId));
        const hoy = fechaLocal(ctx.ahora, s0?.zona_horaria ?? "America/Mexico_City");
        if (entrada.fecha < hoy) {
          const desfase = (Date.parse(hoy) - Date.parse(entrada.fecha)) / 86_400_000;
          const avisoPasado = `Pediste desde el ${entrada.fecha}, pero ese día ya pasó: hoy es ${describirFecha(hoy)}. Busqué desde hoy.`;
          if (!entrada.hasta || entrada.hasta === entrada.fecha) {
            return { fecha: entrada.fecha, disponible: false, nota: `Ese día ya pasó: hoy es ${describirFecha(hoy)}. Busca a partir de hoy.` };
          }
          // Se recorre todo el rango para empezar hoy, con el mismo número de días
          const hastaNuevo = new Date(Date.parse(entrada.hasta) + desfase * 86_400_000).toISOString().slice(0, 10);
          const r = await ejecutarHerramienta("buscar_horarios", { ...entrada, fecha: hoy, hasta: hastaNuevo }, ctx);
          return { aviso: avisoPasado, ...(r as Record<string, unknown>) };
        }
      }
      if (entrada.hasta && entrada.hasta !== entrada.fecha) {
        // Varios días en una sola llamada (para ofrecer opciones de las próximas semanas)
        if (!fechaValida(entrada.hasta) || entrada.hasta < entrada.fecha) return { error: "'hasta' inválido, usa YYYY-MM-DD" };
        const dias: string[] = [];
        for (let d = new Date(`${entrada.fecha}T12:00:00Z`); dias.length < 15; d.setUTCDate(d.getUTCDate() + 1)) {
          const f = d.toISOString().slice(0, 10);
          if (f > entrada.hasta) break;
          dias.push(f);
        }
        const conLugar = [];
        const sinLugar: string[] = [];
        for (const f of dias) {
          const r = await ejecutarHerramienta("buscar_horarios", { ...entrada, fecha: f, hasta: undefined }, ctx);
          // deno-lint-ignore no-explicit-any
          const x = r as any;
          if (x.disponible) conLugar.push({ fecha: f, dia: describirFecha(f), horarios: x.horarios_del_dia });
          else sinLugar.push(f);
        }
        return { dias_con_lugar: conLugar, dias_sin_lugar: sinLugar };
      }
      const { config, citas: todas } = await cargarDatos(db, salonId, entrada.fecha, ctx.calendario);
      const citas = todas.filter((c) => c.id !== entrada.cita_a_mover_id);
      const opciones = buscarHorarios(config, citas, {
        servicioId: entrada.servicio_id, fecha: entrada.fecha, estilistaId: entrada.estilista_id,
        ahora: ctx.ahora.toISOString(),
      });
      if (opciones.length === 0) return { fecha: entrada.fecha, disponible: false };
      // Todas las horas en que puede empezar con alguna estilista, juntas en rangos
      const minutosInicio = [...new Set(opciones.flatMap((o) => o.inicios.map((i) => aMinutos(i.hora))))].sort((a, b) => a - b);
      const horariosDelDia = agruparEnVentanas(minutosInicio, config.intervaloMinutos)
        .map((v) => (v.desde === v.hasta ? `a las ${horaDoce(v.desde)}` : `de ${horaDoce(v.desde)} a ${horaDoce(v.hasta)}`));
      return {
        fecha: entrada.fecha,
        disponible: true,
        horarios_del_dia: horariosDelDia,
        opciones: opciones.map((o) => ({
          estilista_id: o.estilistaId,
          estilista: o.estilistaNombre,
          ventanas_de_inicio: o.ventanas.map((v) => (v.desde === v.hasta ? v.desde : `${v.desde} a ${v.hasta}`)),
          horas_de_inicio: o.inicios.map((i) => i.hora),
          nota: o.inicios.some((i) => i.duracionReducida)
            ? "En algunos horarios solo cabe la duración mínima del servicio."
            : undefined,
        })),
      };
    }

    case "crear_cita": {
      if (!fechaValida(entrada.fecha)) return { ok: false, motivo: "Fecha inválida" };
      if (entrada.nombre_clienta) {
        await db.from("clientas").update({ nombre: entrada.nombre_clienta }).eq("id", ctx.clientaId);
      }
      return await crearCitaInterna(ctx, {
        clientaId: ctx.clientaId, servicioId: entrada.servicio_id, estilistaId: entrada.estilista_id,
        fecha: entrada.fecha, hora: entrada.hora, creadaPor: "agente",
      });
    }

    case "mover_cita": {
      if (!fechaValida(entrada.fecha)) return { ok: false, motivo: "Fecha inválida" };
      const [cita] = await leer(
        db.from("citas").select("*").eq("id", entrada.cita_id).eq("salon_id", salonId).eq("clienta_id", ctx.clientaId),
      );
      if (!cita || !["pendiente", "confirmada"].includes(cita.estado)) {
        return { ok: false, motivo: "No encontré esa cita activa." };
      }
      const movida = await moverCitaInterna(ctx, cita, entrada.fecha, entrada.hora, entrada.estilista_id);
      if (!movida.ok) return movida;

      const [salon] = await leer(db.from("salones").select("horas_cancelacion").eq("id", salonId));
      const horasFaltantes = (new Date(cita.inicio).getTime() - ctx.ahora.getTime()) / 3_600_000;
      return {
        ok: true, cita_id: cita.id, fecha: entrada.fecha, hora: entrada.hora,
        cambio_con_poca_anticipacion: salon.horas_cancelacion != null && horasFaltantes < salon.horas_cancelacion,
      };
    }

    case "enviar_ejemplos": {
      if (!ctx.mensajero || !ctx.phoneNumberId) return { ok: false, motivo: "Por ahora no puedo mandar fotos." };
      let fotos = await leer(db.from("galeria").select("*").eq("salon_id", salonId).eq("activa", true));
      if (entrada.servicio_id) {
        const delServicio = fotos.filter((f) => f.servicio_id === entrada.servicio_id);
        // Si no hay fotos ligadas al servicio, se buscan por su nombre en la descripción
        const [s] = delServicio.length ? [] : await leer(db.from("servicios").select("nombre").eq("id", entrada.servicio_id));
        const nombreServicio = String(s?.nombre ?? "").toLowerCase().replace(/\(.*?\)/g, "").trim();
        fotos = delServicio.length ? delServicio
          : nombreServicio ? fotos.filter((f) => f.descripcion.toLowerCase().includes(nombreServicio)) : [];
      }
      if (entrada.busqueda) {
        const palabras = String(entrada.busqueda).toLowerCase().split(/\s+/).filter(Boolean);
        fotos = fotos.filter((f) => palabras.some((p) => f.descripcion.toLowerCase().includes(p)));
      }
      if (!fotos.length) return { ok: false, motivo: "No hay fotos de ejemplo de eso." };
      const [clienta] = await leer(db.from("clientas").select("telefono").eq("id", ctx.clientaId));
      const enviadas: string[] = [];
      for (const f of fotos.slice(0, 3)) {
        const enlace = await enlaceTemporal(db, f.path);
        if (enlace && await ctx.mensajero.archivo(ctx.phoneNumberId, clienta.telefono, enlace, f.mime, f.descripcion)) {
          enviadas.push(f.descripcion);
        }
      }
      return { ok: enviadas.length > 0, enviadas };
    }

    case "ver_citas_clienta": {
      const [salon] = await leer(db.from("salones").select("zona_horaria").eq("id", salonId));
      const citas = await leer(
        db.from("citas")
          .select("id, inicio, estado, anticipo, servicios(nombre), estilistas(nombre)")
          .eq("salon_id", salonId)
          .eq("clienta_id", ctx.clientaId)
          .in("estado", ["pendiente", "confirmada"])
          .gte("inicio", ctx.ahora.toISOString())
          .order("inicio"),
      );
      return {
        citas: citas.map((c) => ({
          cita_id: c.id,
          servicio: c.servicios?.nombre,
          estilista: c.estilistas?.nombre,
          fecha: describirFecha(fechaLocal(new Date(c.inicio), salon.zona_horaria)),
          hora: horaLocal(c.inicio, salon.zona_horaria),
          estado: c.estado,
          anticipo: c.anticipo,
        })),
      };
    }

    case "cancelar_cita": {
      const [cita] = await leer(
        db.from("citas").select("id, inicio, estado, estilista_id, google_event_id").eq("id", entrada.cita_id)
          .eq("salon_id", salonId).eq("clienta_id", ctx.clientaId),
      );
      if (!cita || !["pendiente", "confirmada"].includes(cita.estado)) {
        return { ok: false, motivo: "No encontré esa cita activa." };
      }
      const [salon] = await leer(db.from("salones").select("horas_cancelacion").eq("id", salonId));
      const horasFaltantes = (new Date(cita.inicio).getTime() - ctx.ahora.getTime()) / 3_600_000;
      await cancelarCitaInterna(ctx, cita);
      return {
        ok: true,
        pierde_anticipo: salon.horas_cancelacion != null && horasFaltantes < salon.horas_cancelacion,
      };
    }

    case "consultar_personal": {
      if (!ctx.consultar) return { ok: false, motivo: "Por ahora no se pueden hacer consultas." };
      let adjunto: { path: string; mime: string } | undefined;
      if (entrada.incluir_foto) {
        const [ultimo] = await leer(db.from("mensajes").select("adjunto_path, adjunto_mime")
          .eq("conversacion_id", ctx.conversacionId).eq("rol", "clienta").not("adjunto_path", "is", null)
          .order("creado_en", { ascending: false }).limit(1));
        if (ultimo) adjunto = { path: ultimo.adjunto_path, mime: ultimo.adjunto_mime };
      }
      const consultaId = await ctx.consultar(ctx.conversacionId, entrada.pregunta, adjunto);
      return { ok: true, consulta_id: consultaId, nota: "Consulta enviada. Espera la respuesta antes de confirmar nada sobre esto." };
    }

    default:
      return { error: `Herramienta desconocida: ${nombre}` };
  }
}

// ---------- Ciclo de conversación ----------

export interface UsoHerramienta {
  nombre: string;
  entrada: unknown;
  resultado: string; // resumido
}

export interface Respuesta {
  texto: string;
  herramientas: UsoHerramienta[];
}

/** Ciclo genérico: Claude responde y usa herramientas hasta terminar. Lo usan los dos agentes. */
export async function cicloConHerramientas(
  sistema: string,
  // deno-lint-ignore no-explicit-any
  herramientas: any[],
  // deno-lint-ignore no-explicit-any
  ejecutar: (nombre: string, entrada: any) => Promise<unknown>,
  historial: MensajeClaude[],
  llamarClaude: LlamarClaude,
  modelo: string,
  respaldo: string,
): Promise<Respuesta> {
  const mensajes: MensajeClaude[] = [...historial];
  const usadas: UsoHerramienta[] = [];

  for (let vuelta = 0; vuelta < 10; vuelta++) {
    // El modelo "piensa" antes de contestar y ese pensamiento cuenta dentro de max_tokens:
    // con poco espacio (ej. al leer un PDF largo) se gastaba todo pensando y no escribía nada.
    // ESFUERZO_CLAUDE (opcional): low | medium | high. Menos esfuerzo = más rápido y barato.
    // deno-lint-ignore no-explicit-any
    const esfuerzo = (globalThis as any).Deno?.env.get("ESFUERZO_CLAUDE");
    const r = await llamarClaude({
      model: modelo, max_tokens: 16000, system: sistema, tools: herramientas, messages: mensajes,
      ...(esfuerzo ? { output_config: { effort: esfuerzo } } : {}),
    });
    if (r.stop_reason !== "tool_use") {
      // deno-lint-ignore no-explicit-any
      const texto = r.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim();
      // A veces el modelo "imita" las notas del historial y escribe "[Usaste herramienta(...)]" como texto,
      // creyendo que así la usó. Eso no ejecuta nada: se le pide que la use de verdad.
      if (/^\[Usaste /m.test(texto) && vuelta < 9) {
        console.error("El modelo escribió una herramienta como texto; se le pide usarla de verdad.");
        mensajes.push({ role: "assistant", content: r.content });
        mensajes.push({
          role: "user",
          content: "[Aviso automático del sistema, no es un mensaje de la persona; no lo menciones ni te disculpes] " +
            "Tu respuesta anterior traía una herramienta escrita como texto (\"[Usaste ...]\"), y eso no ejecuta nada. " +
            "Llama la herramienta de verdad y después responde normal a lo último que te pidieron.",
        });
        continue;
      }
      if (!texto) {
        // Nunca mandar un mensaje vacío (WhatsApp lo rechaza y la persona se queda sin respuesta)
        console.error("Claude terminó sin texto:", r.stop_reason, JSON.stringify(r.content).slice(0, 300));
        return { texto: respaldo, herramientas: usadas };
      }
      return { texto: texto.replace(/^\[Usaste [^\n]*\n?/gm, "").trim() || respaldo, herramientas: usadas };
    }
    mensajes.push({ role: "assistant", content: r.content });
    const resultados = [];
    // deno-lint-ignore no-explicit-any
    for (const bloque of r.content.filter((b: any) => b.type === "tool_use")) {
      let resultado: unknown;
      try {
        resultado = await ejecutar(bloque.name, bloque.input);
      } catch (e) {
        resultado = { error: (e as Error).message };
      }
      const json = JSON.stringify(resultado);
      // Se guarda completo, para que en los mensajes siguientes siga viendo lo que consultó
      usadas.push({ nombre: bloque.name, entrada: bloque.input, resultado: json.slice(0, LARGO_GUARDADO) });
      resultados.push({ type: "tool_result", tool_use_id: bloque.id, content: json });
    }
    mensajes.push({ role: "user", content: resultados });
  }
  return { texto: respaldo, herramientas: usadas };
}

export async function responder(
  ctx: Contexto,
  historial: MensajeClaude[],
  llamarClaude: LlamarClaude,
  modelo: string,
  // deno-lint-ignore no-explicit-any
  adjunto?: any,
): Promise<Respuesta> {
  const sistema = await construirInstrucciones(ctx.db, ctx.salonId, ctx.ahora);
  return await cicloConHerramientas(
    sistema, HERRAMIENTAS, (nombre, entrada) => ejecutarHerramienta(nombre, entrada, ctx),
    conAdjunto(historial, adjunto), llamarClaude, modelo, "Dame un momento, en seguida te confirmo.",
  );
}

/** Agrega un archivo (foto o PDF) al último mensaje del historial, solo para este turno. */
// deno-lint-ignore no-explicit-any
export function conAdjunto(historial: MensajeClaude[], bloque: any): MensajeClaude[] {
  const bloques = (Array.isArray(bloque) ? bloque : [bloque]).filter(Boolean);
  if (!bloques.length || !historial.length) return historial;
  const copia = [...historial];
  const ultimo = copia[copia.length - 1];
  const resto = typeof ultimo.content === "string" ? [{ type: "text", text: ultimo.content }] : ultimo.content;
  copia[copia.length - 1] = { role: ultimo.role, content: [...bloques, ...resto] };
  return copia;
}

/** Convierte los mensajes guardados al formato de Claude (turnos alternados, empezando por la clienta). */
/**
 * Arma el historial para Claude. Las herramientas que se usaron en turnos anteriores
 * se ponen como llamadas reales (tool_use / tool_result), no como texto: si van como
 * texto, el modelo a veces las imita escribiéndolas en vez de usarlas.
 */
/** Nota que se agrega a los resultados viejos que se guardaron recortados. */
export const RECORTADO = "[Este resultado no se guardó completo en el historial. Cuando usaste la herramienta lo viste completo, así que lo que contestaste en ese momento era correcto. Si ahora necesitas esos datos, vuelve a llamar la herramienta: siempre regresa todo completo.]";
/** "13:30" → "1:30 p.m." */
function horaDoce(h: string): string {
  const [hh, mm] = h.split(":").map(Number);
  return `${hh % 12 === 0 ? 12 : hh % 12}:${String(mm).padStart(2, "0")} ${hh < 12 ? "a.m." : "p.m."}`;
}

/** Las búsquedas de horarios viejas no se reusan: la agenda cambia (Lana agrega citas a mano en su calendario). */
export const AGENDA_VIEJA = "[Búsqueda anterior. Lo que ofreciste en ese momento era correcto: no te disculpes ni digas que estaba mal. Pero la agenda pudo cambiar desde entonces, así que si vas a ofrecer o confirmar horarios, vuelve a llamar buscar_horarios ahora.]";
export const REPETIDO = "[Más abajo en la conversación volviste a usar esta misma herramienta: usa ese resultado, que es el más actual.]";
/** Hasta cuántos caracteres se guarda cada resultado de herramienta (antes eran 600). */
export const LARGO_GUARDADO = 200_000;

export function historialConHerramientas(
  filas: { rol: string; texto: string; herramientas?: UsoHerramienta[] | null }[],
  rolAsistente: string,
  textoDe: (f: { rol: string; texto: string }) => string,
  nombresValidos: Set<string>,
): MensajeClaude[] {
  const h: MensajeClaude[] = [];
  // deno-lint-ignore no-explicit-any
  const bloques = (c: string | any[]) => (typeof c === "string" ? (c ? [{ type: "text", text: c }] : []) : c);
  // deno-lint-ignore no-explicit-any
  const agregar = (role: "user" | "assistant", contenido: string | any[]) => {
    const ultimo = h[h.length - 1];
    if (ultimo && ultimo.role === role) {
      ultimo.content = typeof ultimo.content === "string" && typeof contenido === "string"
        ? `${ultimo.content}\n${contenido}` : [...bloques(ultimo.content), ...bloques(contenido)];
    } else h.push({ role, content: contenido });
  };
  // Última vez que se usó cada herramienta: los resultados largos repetidos se reemplazan por una nota
  const ultimoUso = new Map<string, number>();
  filas.forEach((f, i) => (f.herramientas ?? []).forEach((u) => ultimoUso.set(u.nombre, i)));
  filas.forEach((f, i) => {
    const role = f.rol === rolAsistente ? "assistant" : "user";
    const texto = textoDe(f);
    const usadas = (f.herramientas ?? []).filter((u) => nombresValidos.has(u.nombre));
    if (role === "assistant" && usadas.length && h.length) {
      const ids = usadas.map((_, j) => `hist_${i}_${j}`);
      agregar("assistant", usadas.map((u, j) => ({ type: "tool_use", id: ids[j], name: u.nombre, input: u.entrada ?? {} })));
      const contenido = (u: UsoHerramienta) => {
        const r = String(u.resultado ?? "");
        if (u.nombre === "buscar_horarios") return AGENDA_VIEJA;
        if (r.length < 600) return r;
        if ((ultimoUso.get(u.nombre) ?? i) > i) return REPETIDO; // hay una consulta más nueva de lo mismo
        // Los mensajes guardados antes de este cambio quedaron cortados en 600: un JSON cortado confunde
        return r.length === 600 || r.length >= LARGO_GUARDADO ? RECORTADO : r;
      };
      agregar("user", usadas.map((u, j) => ({ type: "tool_result", tool_use_id: ids[j], content: contenido(u) })));
    }
    if (texto) agregar(role, texto);
  });
  while (h.length && h[0].role !== "user") h.shift();
  // Si quedó un tool_use sin su respuesta al final, se quita
  return h;
}

/**
 * Marca de fecha cada vez que cambia el día en la plática. No se quita nada del historial:
 * solo sirve para que el agente sepa cuándo se dijo cada cosa (si no, retoma días que ya pasaron).
 */
export function separarConversaciones<T extends { rol: string; texto: string; creado_en?: string | null }>(
  filas: T[], zona = "America/Mexico_City",
): (T | { rol: string; texto: string })[] {
  const salida: (T | { rol: string; texto: string })[] = [];
  let diaAnterior: string | null = null;
  for (const f of filas) {
    const dia = f.creado_en ? fechaLocal(new Date(f.creado_en), zona) : null;
    if (dia && diaAnterior && dia !== diaAnterior) {
      salida.push({
        rol: "sistema",
        texto: `Los mensajes de aquí en adelante son del ${describirFecha(dia)}. Lo de arriba se habló otro día: si ahí se mencionan fechas u horarios, revisa si ya pasaron y vuelve a buscar en la agenda antes de ofrecer algo.`,
      });
    }
    salida.push(f);
    if (dia) diaAnterior = dia;
  }
  return salida;
}

export function armarHistorial(
  filasOriginales: { rol: string; texto: string; herramientas?: UsoHerramienta[] | null; creado_en?: string | null }[],
): MensajeClaude[] {
  const filas = separarConversaciones(filasOriginales);
  // Los mensajes del personal van como notas internas del lado "user" (la clienta no los ve)
  return historialConHerramientas(filas, "agente", (f) =>
    f.rol === "persona" ? `[Mensaje interno del personal] ${f.texto}`
      : f.rol === "sistema" ? `[Nota interna del sistema] ${f.texto}` : f.texto,
    new Set(HERRAMIENTAS.map((t) => t.name)));
}
