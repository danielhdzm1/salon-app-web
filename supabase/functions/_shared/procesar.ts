// =============================================================
// Procesa un mensaje de una clienta: lo guarda, decide si contesta
// el agente o una persona, y guarda la respuesta.
// Lo usan tanto la función "agente" (pruebas) como "whatsapp".
// =============================================================
import { armarHistorial, type LlamarClaude, responder } from "./agente.ts";
import { obtenerConversacion, telefonoNormal } from "./conversacion.ts";
import type { Cliente } from "./db.ts";
import type { Calendario } from "./calendario.ts";
import type { Mensajero } from "./mensajeria.ts";

export interface Extras {
  calendario?: Calendario | null;
  consultar?: (conversacionId: string, pregunta: string, adjunto?: { path: string; mime: string }) => Promise<string>;
  mensajero?: Mensajero;
  phoneNumberId?: string;
}

export interface Resultado {
  respuesta: string | null; // null = no contesta la IA
  estado: "agente" | "humano";
  conversacionId?: string;
  duplicado?: boolean;
}

export async function procesarMensaje(
  db: Cliente,
  // deno-lint-ignore no-explicit-any
  datos: {
    salonId: string; telefono: string; texto: string; whatsappId?: string;
    adjunto?: any; adjuntoPath?: string | null; adjuntoMime?: string;
  },
  llamar: LlamarClaude,
  modelo: string,
  extras: Extras = {},
  ahora = new Date(),
): Promise<Resultado> {
  const conv = await obtenerConversacion(db, datos.salonId, datos.telefono);

  const guardado = await db.from("mensajes")
    .insert({
      conversacion_id: conv.id, rol: "clienta", texto: datos.texto, whatsapp_id: datos.whatsappId ?? null,
      adjunto_path: datos.adjuntoPath ?? null, adjunto_mime: datos.adjuntoPath ? datos.adjuntoMime : null,
    })
    .select("id").single();
  if (guardado.error) {
    if (guardado.error.code === "23505") return { respuesta: null, estado: "agente", duplicado: true }; // ya lo recibimos
    throw new Error(guardado.error.message);
  }

  // Si una persona tomó la conversación, la IA no contesta
  if (conv.estado === "humano") return { respuesta: null, estado: "humano", conversacionId: conv.id };
  // Si la dueña le acaba de escribir a esta clienta desde su app, el agente espera
  if (conv.pausa_hasta && new Date(conv.pausa_hasta) > ahora) {
    return { respuesta: null, estado: "humano", conversacionId: conv.id };
  }

  const texto = await turnoDelAgente(db, datos.salonId, conv, llamar, modelo, extras, ahora, datos.adjunto);
  return { respuesta: texto, estado: "agente", conversacionId: conv.id };
}

/** El agente lee el historial, responde (usando herramientas) y guarda su respuesta. */
async function turnoDelAgente(
  db: Cliente, salonId: string, conv: { id: string; clienta_id: string },
  llamar: LlamarClaude, modelo: string, extras: Extras, ahora: Date,
  // deno-lint-ignore no-explicit-any
  adjunto?: any,
): Promise<string> {
  const { data: filas } = await db.from("mensajes")
    .select("rol, texto, herramientas, creado_en").eq("conversacion_id", conv.id)
    .order("creado_en", { ascending: false }).limit(60);

  const { texto, herramientas } = await responder(
    {
      db, salonId, clientaId: conv.clienta_id, conversacionId: conv.id, ahora,
      calendario: extras.calendario ?? undefined, consultar: extras.consultar,
      mensajero: extras.mensajero, phoneNumberId: extras.phoneNumberId,
    },
    armarHistorial((filas ?? []).reverse()),
    llamar,
    modelo,
    adjunto,
  );

  await db.from("mensajes").insert({
    conversacion_id: conv.id, rol: "agente", texto,
    herramientas: herramientas.length ? herramientas : null,
  });
  await db.from("conversaciones").update({ actualizado_en: new Date().toISOString() }).eq("id", conv.id);
  return texto;
}

/**
 * Después de que el personal responde una consulta (ya guardada como mensaje "persona"),
 * el agente continúa la conversación con la clienta. Regresa lo que hay que mandarle.
 */
export async function continuarConversacion(
  db: Cliente, salonId: string, conversacionId: string,
  llamar: LlamarClaude, modelo: string, extras: Extras = {}, ahora = new Date(),
): Promise<string | null> {
  const { data: conv } = await db.from("conversaciones").select("id, estado, clienta_id").eq("id", conversacionId).single();
  if (!conv || conv.estado === "humano") return null;
  return await turnoDelAgente(db, salonId, conv, llamar, modelo, extras, ahora);
}

/**
 * La dueña le escribió a una clienta desde su app de WhatsApp Business (coexistencia).
 * Se guarda en el historial para que el agente sepa qué le dijo y siga desde ahí.
 */
export async function registrarMensajeDelSalon(
  db: Cliente, salonId: string, telefonoClienta: string, texto: string, ahora = new Date(),
) {
  const conv = await obtenerConversacion(db, salonId, telefonoNormal(telefonoClienta));
  const { data: salon } = await db.from("salones").select("pausa_minutos").eq("id", salonId).maybeSingle();
  const minutos = Number(salon?.pausa_minutos ?? 0);
  await db.from("mensajes").insert({
    conversacion_id: conv.id, rol: "sistema",
    texto: `El salón le escribió directo a la clienta desde su WhatsApp: «${texto}». Toma en cuenta lo que le dijo.`,
  });
  // Pausa opcional (salones.pausa_minutos); en 0 el agente sigue contestando normal
  await db.from("conversaciones").update({
    pausa_hasta: minutos > 0 ? new Date(ahora.getTime() + minutos * 60_000).toISOString() : null,
    actualizado_en: ahora.toISOString(),
  }).eq("id", conv.id);
}
