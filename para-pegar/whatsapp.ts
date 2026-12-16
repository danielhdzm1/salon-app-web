// ARCHIVO GENERADO: no lo edites aquí. Edita supabase/functions/ y vuelve a armarlo.
import { createClient } from "jsr:@supabase/supabase-js@2";

// ----- _shared/db.ts -----
// Tipos y ayudas comunes para leer la base de datos.
// Lo mínimo que usamos del cliente de Supabase (así también se puede probar con datos falsos).
// deno-lint-ignore no-explicit-any
// deno-lint-ignore no-explicit-any
export type Cliente = { from: (tabla: string) => any; storage?: any; rpc?: any };
// deno-lint-ignore no-explicit-any
export type Fila = Record<string, any>;

export async function leer(
  consulta: PromiseLike<{ data: Fila[] | null; error: { message: string } | null }>,
): Promise<Fila[]> {
  const { data, error } = await consulta;
  if (error) throw new Error(error.message);
  return data ?? [];
}

// ----- _shared/uso.ts -----
// =============================================================
// Registro de uso de servicios externos (para el reporte y las alertas).
// Cada función activa el registro al arrancar con activarRegistroUso(db).
// Si no está activo (ej. en pruebas), anotarUso no hace nada.
// =============================================================

let dbUso: Cliente | null = null;

export function activarRegistroUso(cliente: Cliente) {
  dbUso = cliente;
}

/** Anota un uso. Nunca falla: si no se puede guardar, solo lo deja en los registros. */
export async function anotarUso(servicio: string, detalle: string, cantidad = 1, costoUsd = 0, datos?: unknown) {
  if (!dbUso) return;
  try {
    const { error } = await dbUso.from("uso_servicios").insert({ servicio, detalle, cantidad, costo_usd: costoUsd, datos: datos ?? null });
    if (error) console.error("No se pudo anotar el uso:", error.message);
  } catch (e) {
    console.error("No se pudo anotar el uso:", (e as Error).message);
  }
}

// ----- _shared/precios.ts -----
// =============================================================
// Precios de los servicios externos (en dólares). Si cambian, solo se
// actualiza este archivo.
//   Claude: platform.claude.com/docs/en/about-claude/pricing (dic 2026)
//   WhatsApp México: tarifas por mensaje vigentes desde el 1 oct 2026
// =============================================================

/** Precio por millón de tokens (prompts de hasta 100,000 tokens). */
export const PRECIOS_CLAUDE: Record<string, { entrada: number; salida: number; cacheLectura: number }> = {
  "claude-haiku-5-5": { entrada: 0.10, salida: 0.50, cacheLectura: 0.01 },
};

// deno-lint-ignore no-explicit-any
export function costoClaude(modelo: string, uso: any): number {
  const p = PRECIOS_CLAUDE[modelo] ?? PRECIOS_CLAUDE["claude-haiku-5-5"];
  const entrada = (uso?.input_tokens ?? 0) + (uso?.cache_creation_input_tokens ?? 0) * 1.25;
  return (entrada * p.entrada + (uso?.output_tokens ?? 0) * p.salida + (uso?.cache_read_input_tokens ?? 0) * p.cacheLectura) / 1_000_000;
}

export const WHATSAPP = {
  servicioGratisAlMes: 1000, // respuestas sin plantilla gratis por número cada mes
  servicio: 0.0085,          // cada respuesta después de las 1,000 gratis
  utilidad: 0.00978,         // plantillas de utilidad (recordatorios, avisos, consultas)
  marketing: 0.04566,        // plantillas de marketing
  plantillasMarketing: ["alerta_sistema"],
};

export const LIMITES_GRATIS = {
  baseBytes: 500 * 1024 * 1024,      // Supabase: 500 MB de base de datos
  archivosBytes: 1024 * 1024 * 1024, // Supabase: 1 GB de archivos
  audiosAlDia: 2000,                 // Groq: 2,000 audios al día
  correosAlDia: 100,                 // Resend: 100 correos al día
};

// ----- _shared/correo.ts -----
// =============================================================
// Correos al soporte (alertas y reporte semanal) con Resend.
// Secretos: RESEND_API_KEY y SOPORTE_EMAIL (el mismo correo de tu
// cuenta de Resend: sin dominio propio, Resend solo deja mandarte a ti).
// =============================================================

export async function enviarCorreo(asunto: string, texto: string): Promise<boolean> {
  // deno-lint-ignore no-explicit-any
  const env = (globalThis as any).Deno?.env;
  const clave = env?.get("RESEND_API_KEY"), para = env?.get("SOPORTE_EMAIL");
  if (!clave || !para) return false;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${clave}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "Sistema del salón <onboarding@resend.dev>", to: [para], subject: asunto, text: texto }),
    });
    if (!r.ok) {
      console.error("No se pudo mandar el correo:", r.status, (await r.text()).slice(0, 300));
      return false;
    }
    await anotarUso("correo", asunto.slice(0, 80));
    return true;
  } catch (e) {
    console.error("No se pudo mandar el correo:", (e as Error).message);
    return false;
  }
}

// ----- _shared/archivos.ts -----
// =============================================================
// Archivos (fotos y PDF) en el almacenamiento privado de Supabase.
// Para mandarlos por WhatsApp se usa un enlace temporal firmado.
// =============================================================

const BUCKET = "adjuntos";
const EXTENSION: Record<string, string> = {
  "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
};

type ConStorage = Cliente;

/** Guarda un archivo y regresa su ruta (o null si falló). */
export async function guardarArchivo(db: ConStorage, salonId: string, nombre: string, a: Adjunto): Promise<string | null> {
  if (!db.storage) return null;
  const mes = new Date().toISOString().slice(0, 7);
  const ruta = `${salonId}/${mes}/${nombre.replace(/[^\w.-]/g, "_")}.${EXTENSION[a.mime] ?? "bin"}`;
  const bytes = Uint8Array.from(atob(a.base64), (c) => c.charCodeAt(0));
  const { error } = await db.storage.from(BUCKET).upload(ruta, bytes, { contentType: a.mime, upsert: true });
  if (error) {
    console.error("No se pudo guardar el archivo:", error.message);
    return null;
  }
  return ruta;
}

/** Enlace temporal (1 hora) para que WhatsApp descargue el archivo. */
export async function enlaceTemporal(db: ConStorage, ruta: string): Promise<string | null> {
  if (!db.storage) return null;
  const { data, error } = await db.storage.from(BUCKET).createSignedUrl(ruta, 3600);
  return error ? null : data?.signedUrl ?? null;
}

/** Descarga un archivo guardado (para que Claude lo vuelva a ver). */
export async function leerArchivo(db: ConStorage, ruta: string, mime: string): Promise<Adjunto | null> {
  if (!db.storage) return null;
  const { data, error } = await db.storage.from(BUCKET).download(ruta);
  if (error || !data) return null;
  const bytes = new Uint8Array(await data.arrayBuffer());
  let binario = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binario += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { mime, base64: btoa(binario) };
}

/** Guarda bytes ya generados (ej. un PDF que arma el sistema) y regresa su ruta. */
export async function guardarBytes(db: ConStorage, ruta: string, bytes: Uint8Array, mime: string): Promise<string | null> {
  if (!db.storage) return null;
  const { error } = await db.storage.from(BUCKET).upload(ruta, bytes, { contentType: mime, upsert: true });
  if (error) {
    console.error("No se pudo guardar el archivo:", error.message);
    return null;
  }
  return ruta;
}

/** Enlace a un archivo guardado que dura varios días (para las fotos de referencia en el calendario). */
export async function enlaceLargo(db: ConStorage, ruta: string, dias = 90): Promise<string | null> {
  if (!db.storage) return null;
  const { data, error } = await db.storage.from(BUCKET).createSignedUrl(ruta, dias * 86_400);
  return error ? null : data?.signedUrl ?? null;
}

// ----- _shared/agenda.ts -----
// =============================================================
// Motor de agenda
// Recibe la configuración del salón y las citas existentes, y regresa
// SOLO los horarios que cumplen todas las reglas. No conversa ni adivina:
// calcula. No depende de ninguna librería, así que corre igual en
// Supabase (Deno), en Node o en el navegador.
// =============================================================

// ---------- Tipos (reflejan las tablas de la base de datos) ----------

export interface Estilista {
  id: string;
  nombre: string;
  activa: boolean;
  maxMinutosDia: number | null;
}

export interface Servicio {
  id: string;
  nombre: string;
  activo: boolean;
  recursoIds: string[]; // ej. la "Mesa de uñas"
}

export interface ServicioEstilista {
  servicioId: string;
  estilistaId: string;
  duracionMinutos: number;
  duracionMinima: number | null; // ej. pestañas: 180 ideal, 150 mínimo
}

export interface Horario {
  estilistaId: string;
  diaSemana: number; // 0 = domingo
  horaInicio: string; // "HH:MM"
  horaFin: string;
  vigenteDesde: string | null; // "YYYY-MM-DD"
  vigenteHasta: string | null;
}

export interface FechaEspecial {
  estilistaId: string | null; // null = todo el salón
  fecha: string;
  cerrado: boolean;
  horaInicio: string | null; // null = cada quien entra a su hora normal
  horaFin: string | null;
}

export interface Recurso {
  id: string;
  cantidad: number;
}

export interface Descanso {
  estilistaId: string;
  duracionMinutos: number;
  inicioDesde: string;
  inicioHasta: string;
  diasSemana: number[] | null; // null = todos los días que trabaja
}

/** Reglas extra que el salón configura (ver migración 0016). */
export interface Regla {
  tipo: "espacio_entre_citas" | "maximo_por_dia" | "solo_en_horario";
  estilistaId: string | null; // null = todas
  servicioId: string | null; // null = todos los servicios
  minutos: number | null;
  cantidad: number | null;
  diasSemana: number[] | null;
  horaDesde: string | null; // "HH:MM"
  horaHasta: string | null; // última hora para empezar
  vigenteDesde?: string | null; // "YYYY-MM-DD"; vacío = siempre
  vigenteHasta?: string | null;
}

export interface ConfigSalon {
  zonaHoraria: string;
  intervaloMinutos: number;
  estilistas: Estilista[];
  servicios: Servicio[];
  serviciosEstilista: ServicioEstilista[];
  horarios: Horario[];
  fechasEspeciales: FechaEspecial[];
  recursos: Recurso[];
  descansos: Descanso[];
  reglas?: Regla[];
}

export interface Cita {
  id?: string;
  estilistaId: string;
  servicioId: string;
  inicio: string; // ISO, ej. "2026-12-16T13:30:00-06:00"
  fin: string;
  estado: string; // solo 'pendiente' y 'confirmada' ocupan lugar
}

export interface Solicitud {
  servicioId: string;
  fecha: string; // "YYYY-MM-DD", fecha local del salón
  estilistaId?: string; // vacío = cualquier estilista que haga el servicio
  ahora?: string; // ISO; no se ofrecen horarios en el pasado
}

export interface Inicio {
  hora: string; // "HH:MM" local
  iso: string; // inicio en ISO
  isoFin: string; // fin en ISO
  duracionMinutos: number;
  duracionReducida: boolean; // true si solo cabe la duración mínima
}

export interface Ventana {
  desde: string; // "HH:MM"
  hasta: string; // "HH:MM": última hora de inicio posible
}

export interface Opcion {
  estilistaId: string;
  estilistaNombre: string;
  ventanas: Ventana[];
  inicios: Inicio[];
}

// ---------- Utilidades de tiempo ----------

type Intervalo = [number, number]; // minutos del día [inicio, fin)

export const aMinutos = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

const aHora = (min: number): string =>
  `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

const diaDeSemana = (fecha: string): number => {
  const [y, m, d] = fecha.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

const seEnciman = (a: Intervalo, b: Intervalo): boolean => a[0] < b[1] && b[0] < a[1];

/** Fecha y minuto local de un instante, en la zona horaria del salón. */
function aLocal(iso: string, zona: string): { fecha: string; minutos: number } {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: zona,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const v = (t: string) => partes.find((p) => p.type === t)!.value;
  return { fecha: `${v("year")}-${v("month")}-${v("day")}`, minutos: Number(v("hour")) * 60 + Number(v("minute")) };
}

/** Instante ISO (UTC) de una fecha y minuto local del salón. */
function aISO(fecha: string, minutos: number, zona: string): string {
  const [y, m, d] = fecha.split("-").map(Number);
  const supuesto = Date.UTC(y, m - 1, d, Math.floor(minutos / 60), minutos % 60);
  let resultado = supuesto;
  for (let i = 0; i < 2; i++) {
    const local = aLocal(new Date(resultado).toISOString(), zona);
    const [ly, lm, ld] = local.fecha.split("-").map(Number);
    const comoUTC = Date.UTC(ly, lm - 1, ld, Math.floor(local.minutos / 60), local.minutos % 60);
    resultado += supuesto - comoUTC;
  }
  return new Date(resultado).toISOString();
}

// ---------- Reglas ----------

/** Horas en que trabaja una estilista en una fecha, ya aplicando fechas especiales. */
export function turnosDelDia(config: ConfigSalon, estilistaId: string, fecha: string): Intervalo[] {
  const dia = diaDeSemana(fecha);
  let turnos: Intervalo[] = config.horarios
    .filter(
      (h) =>
        h.estilistaId === estilistaId &&
        h.diaSemana === dia &&
        (h.vigenteDesde === null || h.vigenteDesde <= fecha) &&
        (h.vigenteHasta === null || h.vigenteHasta >= fecha),
    )
    .map((h) => [aMinutos(h.horaInicio), aMinutos(h.horaFin)]);

  const especiales = config.fechasEspeciales.filter(
    (f) => f.fecha === fecha && (f.estilistaId === null || f.estilistaId === estilistaId),
  );
  for (const f of especiales) {
    if (f.cerrado) return [];
    const fin = aMinutos(f.horaFin!);
    if (f.horaInicio !== null && f.estilistaId === estilistaId) {
      turnos = [[aMinutos(f.horaInicio), fin]]; // horario distinto solo para ella
    } else {
      const ini = f.horaInicio !== null ? aMinutos(f.horaInicio) : 0;
      turnos = turnos.map(([a, b]) => [Math.max(a, ini), Math.min(b, fin)] as Intervalo);
    }
  }
  return turnos.filter(([a, b]) => b > a);
}

/** Cuántas citas hay al mismo tiempo, como máximo, dentro de un intervalo. */
function maximoSimultaneo(ocupados: Intervalo[], iv: Intervalo): number {
  const puntos = [iv[0], ...ocupados.map((o) => o[0]).filter((s) => s > iv[0] && s < iv[1])];
  let maximo = 0;
  for (const p of puntos) {
    const enP = ocupados.filter(([s, e]) => s <= p && p < e).length;
    maximo = Math.max(maximo, enP);
  }
  return maximo;
}

/** ¿Queda lugar para el descanso (ej. la comida) con estas citas? */
function cabeDescanso(d: Descanso, turnos: Intervalo[], ocupados: Intervalo[]): boolean {
  const desde = aMinutos(d.inicioDesde);
  const hasta = aMinutos(d.inicioHasta);
  let aplicaHoy = false;
  for (let b = desde; b <= hasta; b += 15) {
    const iv: Intervalo = [b, b + d.duracionMinutos];
    if (!turnos.some(([a, z]) => iv[0] >= a && iv[1] <= z)) continue;
    aplicaHoy = true; // el descanso cae dentro de su turno
    if (!ocupados.some((o) => seEnciman(o, iv))) return true;
  }
  return !aplicaHoy; // si su turno no cubre la hora de comida, la regla no aplica
}

// ---------- Búsqueda de horarios ----------

export function buscarHorarios(config: ConfigSalon, citas: Cita[], solicitud: Solicitud): Opcion[] {
  const { zonaHoraria: zona, intervaloMinutos: paso } = config;
  const servicio = config.servicios.find((s) => s.id === solicitud.servicioId && s.activo);
  if (!servicio) return [];

  // Citas activas de ese día, en minutos locales
  const delDia = citas
    .filter((c) => c.estado === "pendiente" || c.estado === "confirmada")
    .map((c) => {
      const ini = aLocal(c.inicio, zona);
      const fin = aLocal(c.fin, zona);
      return { ...c, fecha: ini.fecha, iv: [ini.minutos, fin.minutos] as Intervalo };
    })
    .filter((c) => c.fecha === solicitud.fecha);

  // Limite del pasado
  let minimoInicio = -1;
  if (solicitud.ahora) {
    const ahora = aLocal(solicitud.ahora, zona);
    if (ahora.fecha > solicitud.fecha) return [];
    if (ahora.fecha === solicitud.fecha) minimoInicio = ahora.minutos;
  }

  // Uso de recursos compartidos ese día (ej. mesas ocupadas)
  const usoRecurso = new Map<string, Intervalo[]>();
  for (const rid of servicio.recursoIds) {
    const servsQueLoUsan = new Set(config.servicios.filter((s) => s.recursoIds.includes(rid)).map((s) => s.id));
    usoRecurso.set(rid, delDia.filter((c) => servsQueLoUsan.has(c.servicioId)).map((c) => c.iv));
  }

  const opciones: Opcion[] = [];
  const asignaciones = config.serviciosEstilista.filter(
    (se) =>
      se.servicioId === servicio.id &&
      (!solicitud.estilistaId || se.estilistaId === solicitud.estilistaId),
  );

  for (const se of asignaciones) {
    const estilista = config.estilistas.find((e) => e.id === se.estilistaId && e.activa);
    if (!estilista) continue;

    const turnos = turnosDelDia(config, estilista.id, solicitud.fecha);
    const ocupados = delDia.filter((c) => c.estilistaId === estilista.id).map((c) => c.iv);
    const minutosOcupados = ocupados.reduce((s, [a, b]) => s + (b - a), 0);
    const descansos = config.descansos.filter(
      (d) =>
        d.estilistaId === estilista.id &&
        (d.diasSemana === null || d.diasSemana.includes(diaDeSemana(solicitud.fecha))),
    );
    const duraciones = [...new Set([se.duracionMinutos, se.duracionMinima ?? se.duracionMinutos])];

    // ----- Reglas extra del salón -----
    const reglas = (config.reglas ?? []).filter((r) =>
      (r.estilistaId === null || r.estilistaId === estilista.id) &&
      (!r.vigenteDesde || solicitud.fecha >= r.vigenteDesde) && (!r.vigenteHasta || solicitud.fecha <= r.vigenteHasta));
    const diaSemana = diaDeSemana(solicitud.fecha);

    // Máximo de citas por día
    const llegoAlMaximo = reglas.some((r) => {
      if (r.tipo !== "maximo_por_dia" || r.cantidad === null) return false;
      if (r.servicioId !== null && r.servicioId !== servicio.id) return false;
      const cuenta = delDia.filter((c) =>
        (r.servicioId === null || c.servicioId === r.servicioId) &&
        (r.estilistaId === null || c.estilistaId === r.estilistaId)
      ).length;
      return cuenta >= r.cantidad;
    });
    if (llegoAlMaximo) continue;

    // Solo en ciertos días u horas (basta con cumplir una de las reglas)
    const horariosPermitidos = reglas.filter((r) => r.tipo === "solo_en_horario" && r.servicioId === servicio.id);
    const permitidoA = (t: number) =>
      horariosPermitidos.length === 0 || horariosPermitidos.some((r) =>
        (!r.diasSemana?.length || r.diasSemana.includes(diaSemana)) &&
        (r.horaDesde === null || t >= aMinutos(r.horaDesde)) &&
        (r.horaHasta === null || t <= aMinutos(r.horaHasta))
      );

    // Espacio libre alrededor de cada cita (ej. para limpiar)
    const espacios = reglas.filter((r) => r.tipo === "espacio_entre_citas" && r.minutos);
    const margen = (servicioExistente: string) => Math.max(0, ...espacios
      .filter((r) => r.servicioId === null || r.servicioId === servicioExistente || r.servicioId === servicio.id)
      .map((r) => r.minutos!));
    const ocupadosConMargen: Intervalo[] = delDia.filter((c) => c.estilistaId === estilista.id).map((c) => {
      const m = margen(c.servicioId);
      return [c.iv[0] - m, c.iv[1] + m];
    });

    const inicios: Inicio[] = [];
    for (const [abre, cierra] of turnos) {
      for (let t = abre; t < cierra; t += paso) {
        if (t <= minimoInicio) continue;
        if (!permitidoA(t)) continue; // el servicio no se agenda a esa hora/día
        for (const dur of duraciones) {
          const iv: Intervalo = [t, t + dur];
          if (iv[1] > cierra) continue; // termina después de que ella sale
          if (ocupadosConMargen.some((o) => seEnciman(o, iv))) continue; // ya tiene cita (o falta el espacio entre citas)
          if (estilista.maxMinutosDia !== null && minutosOcupados + dur > estilista.maxMinutosDia) continue;
          const sinRecurso = servicio.recursoIds.some((rid) => {
            const recurso = config.recursos.find((r) => r.id === rid);
            return recurso !== undefined && maximoSimultaneo(usoRecurso.get(rid)!, iv) >= recurso.cantidad;
          });
          if (sinRecurso) continue; // ej. las dos mesas ocupadas
          if (!descansos.every((d) => cabeDescanso(d, turnos, [...ocupados, iv]))) continue; // le quita la comida

          inicios.push({
            hora: aHora(t),
            iso: aISO(solicitud.fecha, t, zona),
            isoFin: aISO(solicitud.fecha, t + dur, zona),
            duracionMinutos: dur,
            duracionReducida: dur < se.duracionMinutos,
          });
          break;
        }
      }
    }

    if (inicios.length > 0) {
      opciones.push({
        estilistaId: estilista.id,
        estilistaNombre: estilista.nombre,
        ventanas: agruparEnVentanas(inicios.map((i) => aMinutos(i.hora)), paso),
        inicios,
      });
    }
  }
  return opciones;
}

/** Junta horarios seguidos en ventanas: 11:00, 11:30, 12:00 → "11:00 a 12:00". */
export function agruparEnVentanas(minutos: number[], paso: number): Ventana[] {
  const ventanas: Ventana[] = [];
  for (const m of minutos) {
    const ultima = ventanas[ventanas.length - 1];
    if (ultima && aMinutos(ultima.hasta) + paso === m) ultima.hasta = aHora(m);
    else ventanas.push({ desde: aHora(m), hasta: aHora(m) });
  }
  return ventanas;
}

/** Revisa que un horario siga disponible justo antes de guardar la cita. */
export function horarioDisponible(
  config: ConfigSalon,
  citas: Cita[],
  solicitud: Solicitud & { estilistaId: string },
  hora: string,
): Inicio | null {
  const opciones = buscarHorarios(config, citas, solicitud);
  return opciones[0]?.inicios.find((i) => i.hora === hora) ?? null;
}

/** Explica una regla en palabras (para el agente y para el asistente del salón). */
export function describirRegla(r: Regla, servicio?: string, estilista?: string): string {
  const texto = describirReglaSola(r, servicio, estilista);
  const vig = r.vigenteDesde && r.vigenteHasta ? ` (del ${r.vigenteDesde} al ${r.vigenteHasta})`
    : r.vigenteDesde ? ` (desde el ${r.vigenteDesde})` : r.vigenteHasta ? ` (hasta el ${r.vigenteHasta})` : "";
  return vig ? texto.replace(/\.$/, `${vig}.`) : texto;
}

function describirReglaSola(r: Regla, servicio?: string, estilista?: string): string {
  const DIAS = ["domingos", "lunes", "martes", "miércoles", "jueves", "viernes", "sábados"];
  const hh = (h: string | null) => h?.slice(0, 5);
  const quien = estilista ? ` con ${estilista}` : "";
  if (r.tipo === "espacio_entre_citas") {
    return `${r.minutos} minutos libres entre una cita y la siguiente${servicio ? ` (antes y después de ${servicio})` : ""}${quien}.`;
  }
  if (r.tipo === "maximo_por_dia") {
    return `Máximo ${r.cantidad} cita(s)${servicio ? ` de ${servicio}` : ""} al día${estilista ? ` con ${estilista}` : " en todo el salón"}.`;
  }
  const dias = r.diasSemana?.length ? ` los ${r.diasSemana.map((d) => DIAS[d]).join(", ")}` : "";
  const horas = r.horaDesde && r.horaHasta ? `, empezando entre ${hh(r.horaDesde)} y ${hh(r.horaHasta)}`
    : r.horaDesde ? `, empezando desde las ${hh(r.horaDesde)}` : r.horaHasta ? `, empezando a más tardar a las ${hh(r.horaHasta)}` : "";
  return `${servicio ?? "Ese servicio"}${quien} solo se agenda${dias}${horas}.`;
}

// ----- _shared/cargar.ts -----
// =============================================================
// Lee de la base de datos todo lo que necesita el motor de agenda
// para un salón y una fecha.
// =============================================================

const sumarDias = (fecha: string, dias: number): string => {
  const [y, m, d] = fecha.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + dias)).toISOString().slice(0, 10);
};

export async function cargarDatos(
  db: Cliente,
  salonId: string,
  fecha: string,
  calendario?: Calendario | null,
): Promise<{ config: ConfigSalon; citas: Cita[] }> {
  const [salon] = await leer(db.from("salones").select("zona_horaria, intervalo_minutos").eq("id", salonId));
  if (!salon) throw new Error("No existe el salón");

  const [estilistas, servicios, recursos, reglas] = await Promise.all([
    leer(db.from("estilistas").select("id, nombre, activa, max_minutos_dia, google_calendar_id").eq("salon_id", salonId)),
    leer(db.from("servicios").select("id, nombre, activo").eq("salon_id", salonId)),
    leer(db.from("recursos").select("id, cantidad").eq("salon_id", salonId)),
    leer(db.from("reglas").select("*").eq("salon_id", salonId).eq("activa", true)),
  ]);
  const idsEstilistas = estilistas.map((e) => e.id);
  const idsServicios = servicios.map((s) => s.id);

  const [asignaciones, usos, horarios, especiales, descansos, citas] = await Promise.all([
    leer(db.from("servicios_estilista").select("*").in("servicio_id", idsServicios)),
    leer(db.from("servicios_recursos").select("*").in("servicio_id", idsServicios)),
    leer(db.from("horarios").select("*").in("estilista_id", idsEstilistas)),
    leer(db.from("fechas_especiales").select("*").eq("salon_id", salonId).eq("fecha", fecha)),
    leer(db.from("descansos").select("*").in("estilista_id", idsEstilistas)),
    // Un día de margen a cada lado por la diferencia de zona horaria
    leer(
      db.from("citas")
        .select("id, estilista_id, servicio_id, inicio, fin, estado, google_event_id")
        .eq("salon_id", salonId)
        .in("estado", ["pendiente", "confirmada"])
        .gte("inicio", sumarDias(fecha, -1))
        .lt("inicio", sumarDias(fecha, 2)),
    ),
  ]);

  const config: ConfigSalon = {
    zonaHoraria: salon.zona_horaria,
    intervaloMinutos: salon.intervalo_minutos,
    estilistas: estilistas.map((e) => ({
      id: e.id, nombre: e.nombre, activa: e.activa, maxMinutosDia: e.max_minutos_dia,
    })),
    servicios: servicios.map((s) => ({
      id: s.id, nombre: s.nombre, activo: s.activo,
      recursoIds: usos.filter((u) => u.servicio_id === s.id).map((u) => u.recurso_id),
    })),
    serviciosEstilista: asignaciones.map((a) => ({
      servicioId: a.servicio_id, estilistaId: a.estilista_id,
      duracionMinutos: a.duracion_minutos, duracionMinima: a.duracion_minima,
    })),
    horarios: horarios.map((h) => ({
      estilistaId: h.estilista_id, diaSemana: h.dia_semana, horaInicio: h.hora_inicio, horaFin: h.hora_fin,
      vigenteDesde: h.vigente_desde, vigenteHasta: h.vigente_hasta,
    })),
    fechasEspeciales: especiales.map((f) => ({
      estilistaId: f.estilista_id, fecha: f.fecha, cerrado: f.cerrado, horaInicio: f.hora_inicio, horaFin: f.hora_fin,
    })),
    recursos: recursos.map((r) => ({ id: r.id, cantidad: r.cantidad })),
    descansos: descansos.map((d) => ({
      estilistaId: d.estilista_id, duracionMinutos: d.duracion_minutos,
      inicioDesde: d.inicio_desde, inicioHasta: d.inicio_hasta, diasSemana: d.dias_semana,
    })),
    reglas: reglas.map(reglaDeFila),
  };

  let lista: Cita[] = citas.map((c) => ({
    id: c.id, estilistaId: c.estilista_id, servicioId: c.servicio_id, inicio: c.inicio, fin: c.fin, estado: c.estado,
  }));
  // El calendario real de Google manda: lo que esté ahí ocupa lugar, lo haya agendado el agente o no
  if (calendario?.listarEventos) {
    lista = await conCalendario(db, calendario, estilistas, citas, lista, sumarDias(fecha, -1), sumarDias(fecha, 2));
  }

  return {
    config,
    citas: lista,
  };
}

/** Convierte una fila de la tabla reglas al formato del motor. */
// deno-lint-ignore no-explicit-any
export const reglaDeFila = (r: any): Regla => ({
  tipo: r.tipo, estilistaId: r.estilista_id, servicioId: r.servicio_id,
  minutos: r.minutos, cantidad: r.cantidad, diasSemana: r.dias_semana,
  horaDesde: r.hora_desde, horaHasta: r.hora_hasta,
  vigenteDesde: r.vigente_desde ?? null, vigenteHasta: r.vigente_hasta ?? null,
});

const sinAcentos = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** ¿De qué estilista es un evento? Por el nombre al inicio del título ("Mia · ...", "Nao gelish"...). */
export function estilistaDelEvento(titulo: string, estilistas: { id: string; nombre: string }[]): string | null {
  const primera = sinAcentos(titulo).match(/[a-zñ]+/)?.[0] ?? "";
  if (primera.length < 3) return null;
  const e = estilistas.find((x) => {
    const nombre = sinAcentos(String(x.nombre).split(" ")[0]);
    return nombre.startsWith(primera) || primera.startsWith(nombre);
  });
  return e?.id ?? null;
}

/**
 * Junta las citas de la base con los eventos reales del calendario:
 * - Evento de una cita del agente: si lo movieron en el calendario, se actualiza la cita.
 * - Cita del agente cuyo evento ya no existe (lo borraron): se cancela.
 * - Cualquier otro evento ocupa a la estilista de su título; sin nombre, ocupa a todas.
 */
async function conCalendario(
  db: Cliente, calendario: Calendario, estilistas: Fila[], filas: Fila[], citas: Cita[], desde: string, hasta: string,
): Promise<Cita[]> {
  const porCalendario = new Map<string, Fila[]>();
  for (const e of estilistas.filter((x) => x.google_calendar_id && x.activa !== false)) {
    porCalendario.set(e.google_calendar_id, [...(porCalendario.get(e.google_calendar_id) ?? []), e]);
  }
  if (!porCalendario.size) return citas;

  const resultado = [...citas];
  const vistos = new Set<string>();
  for (const [calendarId, suyas] of porCalendario) {
    let eventos: EventoCalendario[];
    try {
      eventos = await calendario.listarEventos!(calendarId, `${desde}T00:00:00-06:00`, `${hasta}T00:00:00-06:00`);
    } catch (e) {
      throw new Error(`No pude revisar el calendario de Google (${(e as Error).message.slice(0, 120)}). No ofrezcas ni agendes horarios ahora: dile a la clienta que en un momento le confirman.`);
    }
    for (const ev of eventos) {
      vistos.add(ev.id);
      const propia = filas.find((c) => c.google_event_id === ev.id);
      if (propia) {
        // La movieron a mano en el calendario: se respeta la hora del calendario
        if (new Date(propia.inicio).getTime() !== new Date(ev.inicio).getTime() ||
            new Date(propia.fin).getTime() !== new Date(ev.fin).getTime()) {
          await db.from("citas").update({ inicio: ev.inicio, fin: ev.fin }).eq("id", propia.id);
          const c = resultado.find((x) => x.id === propia.id);
          if (c) { c.inicio = ev.inicio; c.fin = ev.fin; }
        }
        continue;
      }
      // Evento de alguien que ya no trabaja ahí (ej. "Mia ..."): no ocupa a nadie
      const deQuien = estilistaDelEvento(ev.titulo, estilistas as { id: string; nombre: string }[]);
      if (deQuien && estilistas.find((x) => x.id === deQuien)?.activa === false) continue;
      const estilistaId = estilistaDelEvento(ev.titulo, suyas as { id: string; nombre: string }[]);
      // Un evento de todo el día (o de varios días) ocupa cada día completo
      const tramos: { inicio: string; fin: string }[] = [];
      if (ev.todoElDia) {
        for (let d = ev.inicio.slice(0, 10); d < ev.fin.slice(0, 10); d = sumarDias(d, 1)) {
          tramos.push({ inicio: `${d}T00:00:00-06:00`, fin: `${d}T23:59:00-06:00` });
        }
      } else tramos.push({ inicio: ev.inicio, fin: ev.fin });
      for (const e of estilistaId ? suyas.filter((x) => x.id === estilistaId) : suyas) {
        tramos.forEach((t, i) => resultado.push({
          id: `gcal:${ev.id}:${e.id}:${i}`, estilistaId: e.id, servicioId: "", inicio: t.inicio, fin: t.fin, estado: "confirmada",
        }));
      }
    }
  }
  // Citas del agente que ya no están en el calendario: alguien las borró, se cancelan
  const calendariosRevisados = new Set(porCalendario.keys());
  for (const f of filas) {
    if (!f.google_event_id || vistos.has(f.google_event_id)) continue;
    const e = estilistas.find((x) => x.id === f.estilista_id);
    if (!e?.google_calendar_id || !calendariosRevisados.has(e.google_calendar_id)) continue;
    await db.from("citas").update({ estado: "cancelada" }).eq("id", f.id);
    const i = resultado.findIndex((x) => x.id === f.id);
    if (i >= 0) resultado.splice(i, 1);
  }
  return resultado;
}

// ----- _shared/conversacion.ts -----
// Busca (o crea) la clienta y su conversación a partir del teléfono.

export async function obtenerConversacion(db: Cliente, salonId: string, telefono: string) {
  let { data: clienta } = await db.from("clientas").select("id")
    .eq("salon_id", salonId).eq("telefono", telefono).maybeSingle();
  if (!clienta) {
    const r = await db.from("clientas").insert({ salon_id: salonId, telefono }).select("id").single();
    if (r.error) throw new Error(r.error.message);
    clienta = r.data;
  }

  let { data: conv } = await db.from("conversaciones").select("id, estado, clienta_id, pausa_hasta")
    .eq("salon_id", salonId).eq("clienta_id", clienta.id).maybeSingle();
  if (!conv) {
    const r = await db.from("conversaciones").insert({ salon_id: salonId, clienta_id: clienta.id })
      .select("id, estado, clienta_id, pausa_hasta").single();
    if (r.error) throw new Error(r.error.message);
    conv = r.data;
  }
  return conv as { id: string; estado: string; clienta_id: string; pausa_hasta?: string | null };
}

/** Números de México: WhatsApp a veces los da como 52 + 10 dígitos y a veces como 521 + 10. Se guardan como 521. */
export const telefonoNormal = (t: string) => (/^52\d{10}$/.test(t) ? `521${t.slice(2)}` : t);

// ----- _shared/calendario.ts -----
// =============================================================
// Google Calendar: copia las citas al calendario de cada estilista.
// Usa una cuenta de servicio (el "robot") guardada en el secreto
// GOOGLE_SERVICE_ACCOUNT. Si el secreto no existe, no hace nada.
// =============================================================

export interface EventoCalendario {
  id: string;
  titulo: string;
  inicio: string; // ISO con zona horaria
  fin: string;
  todoElDia: boolean;
}

export interface Calendario {
  crearEvento(calendarId: string, evento: { titulo: string; descripcion: string; inicio: string; fin: string }): Promise<string>;
  borrarEvento(calendarId: string, eventoId: string): Promise<void>;
  /** Cambia la descripción de un evento (por ejemplo, para agregar fotos de referencia). */
  actualizarDescripcion?(calendarId: string, eventoId: string, descripcion: string): Promise<void>;
  /** Eventos que se cruzan con el rango [desde, hasta). */
  listarEventos?(calendarId: string, desde: string, hasta: string): Promise<EventoCalendario[]>;
}

const API = "https://www.googleapis.com/calendar/v3/calendars";

const base64url = (datos: Uint8Array | string) => {
  const bytes = typeof datos === "string" ? new TextEncoder().encode(datos) : datos;
  let binario = "";
  for (const b of bytes) binario += String.fromCharCode(b);
  return btoa(binario).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** Crea un calendario de Google a partir de la llave del robot. */
export function crearCalendarioGoogle(
  cuentaServicio: { client_email: string; private_key: string },
  pedir: typeof fetch = fetch,
): Calendario {
  let token: { valor: string; vence: number } | null = null;

  async function obtenerToken(): Promise<string> {
    const ahora = Math.floor(Date.now() / 1000);
    if (token && token.vence - 60 > ahora) return token.valor;

    // Firma un JWT con la llave privada del robot y lo cambia por un token de acceso
    const pem = cuentaServicio.private_key.replace(/-----[^-]+-----/g, "").replace(/\s/g, "");
    const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
    const llave = await crypto.subtle.importKey(
      "pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"],
    );
    const encabezado = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const datos = base64url(JSON.stringify({
      iss: cuentaServicio.client_email,
      scope: "https://www.googleapis.com/auth/calendar.events",
      aud: "https://oauth2.googleapis.com/token",
      iat: ahora,
      exp: ahora + 3600,
    }));
    const firma = new Uint8Array(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", llave, new TextEncoder().encode(`${encabezado}.${datos}`)),
    );
    const r = await pedir("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${encabezado}.${datos}.${base64url(firma)}`,
      }),
    });
    const json = await r.json();
    if (!r.ok) throw new Error(`Google token: ${json.error_description ?? json.error ?? r.status}`);
    token = { valor: json.access_token, vence: ahora + (json.expires_in ?? 3600) };
    return token.valor;
  }

  return {
    async crearEvento(calendarId, evento) {
      const r = await pedir(`${API}/${encodeURIComponent(calendarId)}/events`, {
        method: "POST",
        headers: { Authorization: `Bearer ${await obtenerToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: evento.titulo,
          description: evento.descripcion,
          start: { dateTime: evento.inicio },
          end: { dateTime: evento.fin },
        }),
      });
      const json = await r.json();
      if (!r.ok) throw new Error(`Google Calendar: ${json.error?.message ?? r.status}`);
      return json.id as string;
    },

    async actualizarDescripcion(calendarId, eventoId, descripcion) {
      const r = await pedir(`${API}/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventoId)}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${await obtenerToken()}`, "Content-Type": "application/json" },
        body: JSON.stringify({ description: descripcion }),
      });
      if (!r.ok) throw new Error(`Google Calendar: ${r.status} ${(await r.text()).slice(0, 200)}`);
    },

    async listarEventos(calendarId, desde, hasta) {
      const eventos: EventoCalendario[] = [];
      let pagina: string | undefined;
      do {
        const q = new URLSearchParams({
          timeMin: desde, timeMax: hasta, singleEvents: "true", orderBy: "startTime",
          maxResults: "250", timeZone: "America/Mexico_City", ...(pagina ? { pageToken: pagina } : {}),
        });
        const r = await pedir(`${API}/${encodeURIComponent(calendarId)}/events?${q}`, {
          headers: { Authorization: `Bearer ${await obtenerToken()}` },
        });
        const json = await r.json();
        if (!r.ok) throw new Error(`Google Calendar: ${json.error?.message ?? r.status}`);
        // deno-lint-ignore no-explicit-any
        for (const e of json.items ?? [] as any[]) {
          if (e.status === "cancelled" || e.transparency === "transparent") continue; // "disponible" no ocupa
          const todoElDia = Boolean(e.start?.date);
          eventos.push({
            id: e.id,
            titulo: String(e.summary ?? ""),
            // Los eventos de todo el día vienen como fecha (el fin es el día siguiente)
            inicio: todoElDia ? `${e.start.date}T00:00:00-06:00` : e.start.dateTime,
            fin: todoElDia ? `${e.end.date}T00:00:00-06:00` : e.end.dateTime,
            todoElDia,
          });
        }
        pagina = json.nextPageToken;
      } while (pagina);
      return eventos;
    },

    async borrarEvento(calendarId, eventoId) {
      const r = await pedir(`${API}/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventoId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${await obtenerToken()}` },
      });
      // 404/410 = ya no existía; no es un error
      if (!r.ok && r.status !== 404 && r.status !== 410) {
        throw new Error(`Google Calendar: ${r.status} ${await r.text()}`);
      }
    },
  };
}

/** El calendario configurado en los secretos de Supabase, o null si no hay. */
export function calendarioDesdeSecretos(): Calendario | null {
  const json = Deno.env.get("GOOGLE_SERVICE_ACCOUNT");
  if (!json) return null;
  return crearCalendarioGoogle(JSON.parse(json));
}

// ----- _shared/agente.ts -----
// =============================================================
// Agente: conversa con la clienta usando Claude y herramientas.
// Claude decide QUÉ decir; las herramientas (y el motor) deciden
// qué horarios existen y guardan las citas.
// =============================================================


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

// ----- _shared/claude.ts -----
// Llamada a la API de Claude (usa el secreto ANTHROPIC_API_KEY de Supabase).


export const modeloClaude = () => Deno.env.get("MODELO_CLAUDE") ?? "claude-haiku-5-5";

// deno-lint-ignore no-explicit-any
export async function llamarClaude(cuerpo: Record<string, any>) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": Deno.env.get("ANTHROPIC_API_KEY")!,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify(cuerpo),
  });
  const datos = await r.json();
  if (!r.ok) throw new Error(`Claude: ${datos?.error?.message ?? r.status}`);
  const modelo = String(cuerpo.model);
  await anotarUso("claude", modelo, 1, costoClaude(modelo, datos.usage), datos.usage ?? null);
  return datos;
}

// ----- _shared/procesar.ts -----
// =============================================================
// Procesa un mensaje de una clienta: lo guarda, decide si contesta
// el agente o una persona, y guarda la respuesta.
// Lo usan tanto la función "agente" (pruebas) como "whatsapp".
// =============================================================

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

// ----- _shared/mensajeria.ts -----
// =============================================================
// Envío de mensajes por WhatsApp (texto, plantillas y reacciones).
// Funciona con dos proveedores:
//   - Meta directo: secreto WHATSAPP_TOKEN
//   - 360dialog (número real con coexistencia): secreto D360_API_KEY.
//     Si este secreto existe, todo se manda por 360dialog.
// Cada envío regresa el id del mensaje en WhatsApp, o null si falló.
// =============================================================


export const VERSION_API = "v27.0";

/**
 * En México, WhatsApp nos entrega los números con un 1 extra después del 52
 * (521 + 10 dígitos), pero para enviar hay que usar 52 + 10 dígitos.
 */
export const numeroParaEnviar = (numero: string) => (/^521\d{10}$/.test(numero) ? `52${numero.slice(3)}` : numero);

/** Para comparar números sin importar el formato: los últimos 10 dígitos. */
export const mismoNumero = (a: string, b: string) =>
  a.replace(/\D/g, "").slice(-10) === b.replace(/\D/g, "").slice(-10);

const D360 = "https://waba-v2.360dialog.io";
// deno-lint-ignore no-explicit-any
const claveD360 = () => (globalThis as any).Deno?.env.get("D360_API_KEY") as string | undefined;
export const usa360dialog = () => Boolean(claveD360());

async function enviar(phoneNumberId: string, cuerpo: Record<string, unknown>): Promise<string | null> {
  const clave = claveD360();
  const r = await fetch(clave ? `${D360}/messages` : `https://graph.facebook.com/${VERSION_API}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: clave
      ? { "D360-API-KEY": clave, "Content-Type": "application/json" }
      : { Authorization: `Bearer ${Deno.env.get("WHATSAPP_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...cuerpo }),
  });
  if (!r.ok) {
    console.error("Error al enviar a WhatsApp:", r.status, await r.text());
    return null;
  }
  const json = await r.json().catch(() => ({}));
  // deno-lint-ignore no-explicit-any
  const c = cuerpo as any;
  await anotarUso("whatsapp", c.type === "template" ? `plantilla:${c.template?.name}` : String(c.type ?? "texto"));
  return json?.messages?.[0]?.id ?? "enviado";
}

export const enviarTexto = (phoneNumberId: string, para: string, texto: string) =>
  enviar(phoneNumberId, { to: numeroParaEnviar(para), type: "text", text: { body: texto } });

/** Manda una plantilla aprobada por Meta; los parámetros llenan {{1}}, {{2}}... en orden. */
export const enviarPlantilla = (
  phoneNumberId: string, para: string, plantilla: string, idioma: string, parametros: string[],
) =>
  enviar(phoneNumberId, {
    to: numeroParaEnviar(para),
    type: "template",
    template: {
      name: plantilla,
      language: { code: idioma },
      components: [{
        type: "body",
        // Meta no acepta saltos de línea ni textos muy largos en los parámetros
        parameters: parametros.map((t) => ({ type: "text", text: t.replace(/\s+/g, " ").trim().slice(0, 300) })),
      }],
    },
  });

/** Reacciona con un emoji a un mensaje (ej. ✅ para confirmar que se reenvió). */
export const reaccionar = (phoneNumberId: string, para: string, mensajeId: string, emoji: string) =>
  enviar(phoneNumberId, { to: numeroParaEnviar(para), type: "reaction", reaction: { message_id: mensajeId, emoji } });

export interface Adjunto {
  mime: string;
  base64: string;
  nombre?: string;
}

/** Tipos de archivo que Claude puede leer. */
export const MIME_LEIBLES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/gif"];
const MAX_BYTES = 10 * 1024 * 1024;

/** Descarga los bytes de cualquier archivo que mandaron por WhatsApp. */
export async function descargarMedia(mediaId: string, maxBytes = MAX_BYTES): Promise<{ mime: string; bytes: Uint8Array } | { error: string }> {
  const clave = claveD360();
  const encabezados: Record<string, string> = clave
    ? { "D360-API-KEY": clave }
    : { Authorization: `Bearer ${Deno.env.get("WHATSAPP_TOKEN")}` };
  const info = await fetch(clave ? `${D360}/${mediaId}` : `https://graph.facebook.com/${VERSION_API}/${mediaId}`, { headers: encabezados });
  if (!info.ok) return { error: "No pude descargar el archivo." };
  const { url, mime_type } = await info.json();
  const mime = String(mime_type ?? "").split(";")[0].trim();
  // Con 360dialog el archivo se baja de su servidor, no del de Meta
  const destino = clave ? String(url).replace("https://lookaside.fbsbx.com", D360) : url;
  const archivo = await fetch(destino, { headers: encabezados });
  if (!archivo.ok) return { error: "No pude descargar el archivo." };
  const bytes = new Uint8Array(await archivo.arrayBuffer());
  if (bytes.length > maxBytes) return { error: `El archivo es muy grande (máximo ${Math.round(maxBytes / 1024 / 1024)} MB).` };
  return { mime, bytes };
}

/** Descarga un archivo que mandaron por WhatsApp (foto o documento) listo para Claude. */
export async function descargarAdjunto(mediaId: string, nombre?: string): Promise<Adjunto | { error: string }> {
  const d = await descargarMedia(mediaId);
  if ("error" in d) return d;
  if (!MIME_LEIBLES.includes(d.mime)) return { error: "Por ahora solo puedo leer PDF o fotos (JPG, PNG)." };
  let binario = "";
  for (let i = 0; i < d.bytes.length; i += 0x8000) binario += String.fromCharCode(...d.bytes.subarray(i, i + 0x8000));
  return { mime: d.mime, base64: btoa(binario), nombre };
}

/** Bloque para mandarle el archivo a Claude. */
export function bloqueAdjunto(a: Adjunto) {
  return a.mime === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: a.mime, data: a.base64 } }
    : { type: "image", source: { type: "base64", media_type: a.mime, data: a.base64 } };
}

/** Manda una foto o un PDF a partir de un enlace (WhatsApp lo descarga). */
export const enviarArchivo = (
  phoneNumberId: string, para: string, enlace: string, mime: string, pie?: string, nombre?: string,
) =>
  enviar(phoneNumberId, mime.startsWith("image/")
    ? { to: numeroParaEnviar(para), type: "image", image: { link: enlace, caption: pie?.slice(0, 1000) } }
    : { to: numeroParaEnviar(para), type: "document", document: { link: enlace, caption: pie?.slice(0, 1000), filename: nombre ?? "archivo.pdf" } });

export interface Mensajero {
  texto: typeof enviarTexto;
  plantilla: typeof enviarPlantilla;
  reaccion: typeof reaccionar;
  archivo: typeof enviarArchivo;
}

export const mensajeroWhatsApp: Mensajero = {
  texto: enviarTexto, plantilla: enviarPlantilla, reaccion: reaccionar, archivo: enviarArchivo,
};

// ----- _shared/alertas.ts -----
// =============================================================
// Alertas técnicas: si algo falla (se acabó la cuota de audios, Claude
// no responde, el calendario falla, algo está por agotarse...), se le
// avisa a quien administra el sistema por correo y por WhatsApp.
// Máximo un aviso al día por problema, para no llenarle el teléfono.
//
// Secretos (Edge Functions → Secrets):
//   SOPORTE_EMAIL + RESEND_API_KEY   correo (llega siempre; ver correo.ts)
//   SOPORTE_WHATSAPP                 tu número, ej. 5215512345678 (llega
//     si le escribiste al número en las últimas 24 h; si no y no hay
//     correo, se intenta con la plantilla alerta_sistema)
// =============================================================

const UN_DIA = 24 * 3_600_000;

/** Avisa al soporte. Nunca falla: si no se puede avisar, solo lo deja en los registros. */
export async function alertar(db: Cliente, salonId: string | null | undefined, problema: string, detalle: string, ahora = new Date()) {
  console.error(`[alerta] ${problema}: ${detalle}`);
  try {
    // deno-lint-ignore no-explicit-any
    const env = (globalThis as any).Deno?.env;
    const soporte = env?.get("SOPORTE_WHATSAPP");
    const hayCorreo = Boolean(env?.get("SOPORTE_EMAIL") && env?.get("RESEND_API_KEY"));
    if (!soporte && !hayCorreo) return;
    const consulta = db.from("salones").select("id, nombre, whatsapp_phone_number_id, idioma_plantilla");
    const [salon] = await leer(salonId ? consulta.eq("id", salonId) : consulta.not("whatsapp_phone_number_id", "is", null));
    if (!salon) return;

    const clave = `${salon.id}:${problema}`;
    const [previa] = await leer(db.from("alertas_sistema").select("*").eq("clave", clave));
    const veces = (previa?.veces ?? 0) + 1;
    if (previa?.ultimo_envio && ahora.getTime() - new Date(previa.ultimo_envio).getTime() < UN_DIA) {
      // Ya se avisó hoy: solo se cuenta
      await db.from("alertas_sistema").update({ veces, ultimo_detalle: detalle, actualizado_en: ahora.toISOString() }).eq("clave", clave);
      return;
    }

    const texto = `⚠️ *Aviso técnico – ${salon.nombre}*\n${detalle}` +
      (veces > 1 ? `\n\n(Pasó ${veces} veces desde el último aviso.)` : "") +
      `\n\nNo volveré a avisar de esto en 24 horas.`;
    const correo = hayCorreo && await enviarCorreo(`⚠️ Aviso técnico – ${salon.nombre}`, texto.replace(/\*/g, ""));
    const puedeWhatsApp = Boolean(soporte && salon.whatsapp_phone_number_id);
    let whatsapp = puedeWhatsApp ? await enviarTexto(salon.whatsapp_phone_number_id, soporte, texto) : null;
    // Sin correo y fuera de las 24 h: se intenta con la plantilla
    if (!whatsapp && !correo && puedeWhatsApp) {
      whatsapp = await enviarPlantilla(salon.whatsapp_phone_number_id, soporte, "alerta_sistema", salon.idioma_plantilla ?? "es_MX",
        [salon.nombre, detalle + (veces > 1 ? ` (pasó ${veces} veces)` : "")]);
    }
    const id = correo || whatsapp;

    const fila = {
      ultimo_detalle: detalle, actualizado_en: ahora.toISOString(),
      ...(id ? { ultimo_envio: ahora.toISOString(), veces: 0 } : { veces }),
    };
    if (previa) await db.from("alertas_sistema").update(fila).eq("clave", clave);
    else await db.from("alertas_sistema").insert({ clave, ...fila });
  } catch (e) {
    console.error("No se pudo mandar la alerta:", (e as Error).message);
  }
}

/** Traduce un error a un aviso entendible y a un "tipo de problema" para agruparlo. */
export function describirError(mensaje: string): { problema: string; detalle: string } {
  if (/^Claude:/.test(mensaje)) {
    const sinSaldo = /credit|balance|billing/i.test(mensaje);
    return {
      problema: "claude",
      detalle: sinSaldo
        ? "Se acabó el saldo de la API de Claude: el agente no está contestando. Recarga en platform.claude.com → Settings → Billing."
        : `La API de Claude está fallando, así que el agente no contesta. Error: ${mensaje.slice(0, 200)}`,
    };
  }
  return { problema: "general", detalle: `Un mensaje no se pudo atender. Error: ${mensaje.slice(0, 200)}` };
}

// ----- _shared/transcripcion.ts -----
// =============================================================
// Notas de voz → texto
// Claude no escucha audios, así que primero los convertimos a texto con
// Whisper (en Groq). Si algún día se quiere cambiar de proveedor, solo
// se cambia este archivo.
//
// Secreto que necesita (Edge Functions → Secrets):
//   GROQ_API_KEY            clave de console.groq.com
// Opcional:
//   MODELO_TRANSCRIPCION    por defecto whisper-large-v3-turbo
// =============================================================

const MAX_AUDIO = 25 * 1024 * 1024; // límite de Groq

export type Transcriptor = (bytes: Uint8Array, mime: string, vocabulario?: string) => Promise<string>;

/**
 * Palabras que se escuchan en el salón (nombre, estilistas y servicios), para que
 * Whisper escriba "Gelish" y no "yelish". Se arma sola con lo que hay guardado,
 * así que si se agrega un servicio nuevo, entra solo desde el siguiente audio.
 */
export async function vocabularioDelSalon(db: Cliente, salonId: string): Promise<string> {
  try {
    const [[salon], estilistas, servicios] = await Promise.all([
      leer(db.from("salones").select("nombre").eq("id", salonId)),
      leer(db.from("estilistas").select("nombre").eq("salon_id", salonId).eq("activa", true)),
      leer(db.from("servicios").select("nombre").eq("salon_id", salonId).eq("activo", true)),
    ]);
    const palabras = [
      salon?.nombre,
      ...estilistas.map((e) => String(e.nombre).split(" ")[0]),
      ...servicios.map((s) => String(s.nombre).replace(/\(.*?\)/g, "").trim()),
    ].filter(Boolean);
    // Whisper solo acepta una pista corta (~224 tokens)
    let texto = "";
    for (const p of [...new Set(palabras)]) {
      if ((texto + p).length > 600) break;
      texto += (texto ? ", " : "") + p;
    }
    return texto;
  } catch {
    return "";
  }
}

/** Manda el audio a Groq y devuelve el texto. */
export const transcribirConGroq: Transcriptor = async (bytes, mime, vocabulario) => {
  const clave = Deno.env.get("GROQ_API_KEY");
  if (!clave) throw new Error("Falta el secreto GROQ_API_KEY");
  const extension = mime.includes("ogg") ? "ogg" : mime.includes("mpeg") ? "mp3" : mime.includes("mp4") || mime.includes("m4a") ? "m4a"
    : mime.includes("amr") ? "amr" : mime.includes("aac") ? "aac" : "ogg";
  const form = new FormData();
  form.append("file", new Blob([bytes as BlobPart], { type: mime }), `audio.${extension}`);
  form.append("model", Deno.env.get("MODELO_TRANSCRIPCION") ?? "whisper-large-v3-turbo");
  form.append("language", "es");
  form.append("response_format", "json");
  if (vocabulario) form.append("prompt", vocabulario);
  const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST", headers: { Authorization: `Bearer ${clave}` }, body: form,
  });
  if (!r.ok) throw new Error(`Groq respondió ${r.status}: ${(await r.text()).slice(0, 200)}`);
  await anotarUso("groq", "audio");
  return String((await r.json()).text ?? "").trim();
};

/**
 * Descarga una nota de voz de WhatsApp y la convierte a texto.
 * Devuelve el texto listo para el agente, o un aviso si no se pudo.
 */
export async function textoDeAudio(
  mediaId: string, vocabulario = "", transcribir: Transcriptor = transcribirConGroq,
): Promise<{ ok: boolean; texto: string; alerta?: string }> {
  try {
    const d = await descargarMedia(mediaId, MAX_AUDIO);
    if ("error" in d) return { ok: false, texto: `[Envió una nota de voz que no se pudo escuchar: ${d.error}]`, alerta: `No pude descargar una nota de voz de WhatsApp: ${d.error}` };
    const texto = await transcribir(d.bytes, d.mime, vocabulario);
    if (!texto) return { ok: false, texto: "[Envió una nota de voz, pero no se escuchó nada claro]" };
    return { ok: true, texto: `[Nota de voz] ${texto}` };
  } catch (e) {
    const m = (e as Error).message;
    const alerta = /Groq respondió 429/.test(m)
      ? "Groq está rechazando los audios por límite de uso (probablemente se acabó la cuota gratis). Mientras, el agente les pide a las clientas que escriban. Revisa console.groq.com."
      : /Groq respondió 401|GROQ_API_KEY/.test(m)
      ? "La clave de Groq no funciona (falta o fue borrada), así que los audios no se transcriben. Revisa el secreto GROQ_API_KEY."
      : `Los audios no se están transcribiendo. Error: ${m.slice(0, 200)}`;
    return { ok: false, texto: "[Envió una nota de voz que no se pudo escuchar por un problema técnico]", alerta };
  }
}

// ----- _shared/personal.ts -----
// =============================================================
// Consultas al personal (atención humana):
// 1. Cuando el agente no sabe algo, crea una consulta y se la manda por
//    WhatsApp a quien tenga "recibe_avisos" (ej. Lana).
// 2. Lana contesta normal. Si desliza una consulta, sabemos exactamente
//    cuál es; si no, se deduce (una sola pendiente, o por el contenido).
// 3. El agente recibe la respuesta y continúa él con la clienta.
// =============================================================

const unaLinea = (t: string, max = 300) => t.replace(/\s+/g, " ").trim().slice(0, max);
const MINUTOS_SEGUIMIENTO = 10; // después de contestar, sus mensajes siguientes se toman como parte de la misma respuesta

export async function personalConAvisos(db: Cliente, salonId: string) {
  return (await leer(db.from("estilistas").select("id, nombre, telefono_whatsapp")
    .eq("salon_id", salonId).eq("recibe_avisos", true)))
    .filter((e) => e.telefono_whatsapp);
}

async function nombreClienta(db: Cliente, conversacionId: string): Promise<string> {
  const [conv] = await leer(db.from("conversaciones").select("clienta_id").eq("id", conversacionId));
  const [clienta] = await leer(db.from("clientas").select("nombre, telefono").eq("id", conv.clienta_id));
  return clienta.nombre ?? clienta.telefono;
}

/** Personal que puede hablar con el sistema por WhatsApp: administradoras y quien recibe consultas. */
export async function personalAutorizado(db: Cliente, salonId: string) {
  return (await leer(db.from("estilistas").select("id, nombre, telefono_whatsapp, es_admin, recibe_avisos")
    .eq("salon_id", salonId)))
    .filter((e) => e.telefono_whatsapp && (e.es_admin || e.recibe_avisos));
}

/** Crea la consulta y se la manda al personal. */
export async function crearConsulta(
  db: Cliente, mensajero: Mensajero | null, salon: Fila, conversacionId: string, pregunta: string,
  adjunto?: { path: string; mime: string },
): Promise<string> {
  const { data: consulta, error } = await db.from("consultas")
    .insert({
      salon_id: salon.id, conversacion_id: conversacionId, pregunta,
      adjunto_path: adjunto?.path ?? null, adjunto_mime: adjunto?.mime ?? null,
    }).select("id").single();
  if (error) throw new Error(error.message);
  if (!mensajero || !salon.whatsapp_phone_number_id) return consulta.id;

  const nombre = await nombreClienta(db, conversacionId);
  // A la dueña se le manda lo que escribió la clienta tal cual, sin interpretación del agente
  const literal = await mensajesDeLaClienta(db, conversacionId);
  const cuerpo = literal || pregunta;
  const texto = `🤖 *Consulta sobre ${nombre}*\n${literal ? `La clienta escribió:\n${literal}` : pregunta}\n\n` +
    `Contéstame aquí. Si tienes varias consultas, desliza esta y responde.`;

  for (const persona of await personalConAvisos(db, salon.id)) {
    // Con foto: la foto lleva la consulta como pie (así Lana puede deslizarla y contestar)
    let id: string | null = null;
    const enlace = adjunto ? await enlaceTemporal(db, adjunto.path) : null;
    if (enlace) id = await mensajero.archivo(salon.whatsapp_phone_number_id, persona.telefono_whatsapp, enlace, adjunto!.mime, texto);
    // Si no, texto normal; si la persona no ha escrito en 24 h, Meta lo rechaza y usamos la plantilla
    if (!id) id = await mensajero.texto(salon.whatsapp_phone_number_id, persona.telefono_whatsapp, texto);
    if (!id) {
      const nota = adjunto ? " (la clienta mandó una foto; contéstame y te la muestro)" : "";
      id = await mensajero.plantilla(salon.whatsapp_phone_number_id, persona.telefono_whatsapp,
        salon.plantilla_aviso, salon.idioma_plantilla, [nombre, unaLinea(cuerpo + nota)]);
    }
    if (id) {
      await db.from("avisos").insert({
        conversacion_id: conversacionId, consulta_id: consulta.id, estilista_id: persona.id, whatsapp_id: id,
      });
      await db.from("mensajes_admin").insert({
        salon_id: salon.id, estilista_id: persona.id, rol: "asistente", texto,
      });
    } else {
      console.error("No se pudo mandar la consulta a", persona.nombre);
    }
  }
  return consulta.id;
}

/** Los mensajes de la clienta desde la última respuesta del agente, tal cual los escribió. */
async function mensajesDeLaClienta(db: Cliente, conversacionId: string): Promise<string> {
  const { data } = await db.from("mensajes").select("rol, texto")
    .eq("conversacion_id", conversacionId).order("creado_en", { ascending: false }).limit(10);
  const suyos: string[] = [];
  for (const m of data ?? []) {
    if (m.rol === "agente") break;
    if (m.rol === "clienta") {
      suyos.unshift(String(m.texto)
        .replace(/^\[Nota de voz\] /, "🎤 ")
        .replace(/^\[Envió una foto\]\s*/, "📷 ")
        .replace(/^\[Envió un documento(?: \(([^)]*)\))?\]\s*/, (_x: string, n?: string) => `📄 ${n ? `${n} ` : ""}`)
        .trim());
    }
  }
  return suyos.slice(-5).map((t) => `«${t}»`).join("\n");
}

/** Con varias consultas abiertas y sin deslizar, Claude decide a cuál se refiere el mensaje. */
async function elegirConsulta(
  llamar: LlamarClaude, modelo: string, candidatas: { id: string; nombre: string; pregunta: string }[], texto: string,
): Promise<string | null> {
  const lista = candidatas.map((c, i) => `${i + 1}. Clienta ${c.nombre}: ${c.pregunta}`).join("\n");
  const r = await llamar({
    model: modelo,
    max_tokens: 10,
    system: "Eres un clasificador. Responde solo con el número de la consulta a la que responde el mensaje, o 0 si no se puede saber con seguridad.",
    messages: [{ role: "user", content: `Consultas abiertas:\n${lista}\n\nMensaje del personal: "${texto}"` }],
  });
  // deno-lint-ignore no-explicit-any
  const n = Number((r.content ?? []).find((b: any) => b.type === "text")?.text?.match(/\d+/)?.[0] ?? 0);
  return n >= 1 && n <= candidatas.length ? candidatas[n - 1].id : null;
}

export type Continuar = (conversacionId: string) => Promise<string | null>;

/**
 * Atiende un mensaje del personal. Regresa false si no hay nada que contestar
 * (sin consultas abiertas), para que se atienda como un mensaje de clienta.
 */
export async function atenderPersonal(
  db: Cliente,
  mensajero: Mensajero,
  salon: Fila,
  persona: Fila,
  m: { from: string; id: string; contextId?: string; tipo: string; texto: string },
  continuar: Continuar,
  llamar: LlamarClaude,
  modelo: string,
  ahora = new Date(),
): Promise<boolean> {
  const telefonoSalon = salon.whatsapp_phone_number_id;

  // 1. ¿A qué consulta responde?
  let consultaId: string | null = null;
  if (m.contextId) {
    const [aviso] = await leer(db.from("avisos").select("consulta_id").eq("whatsapp_id", m.contextId));
    consultaId = aviso?.consulta_id ?? null;
  }
  if (!consultaId) {
    const pendientes = await leer(db.from("consultas").select("*").eq("salon_id", salon.id).eq("estado", "pendiente"));
    const desde = new Date(ahora.getTime() - MINUTOS_SEGUIMIENTO * 60_000).toISOString();
    const recientes = await leer(db.from("consultas").select("*").eq("salon_id", salon.id)
      .eq("estado", "respondida").gte("respondida_en", desde));
    const abiertas = pendientes.length ? pendientes : recientes;
    if (abiertas.length === 0) return false; // no hay nada que contestar: es un mensaje normal

    if (abiertas.length === 1) {
      consultaId = abiertas[0].id;
    } else {
      const candidatas = await Promise.all(abiertas.map(async (c) => ({
        id: c.id, pregunta: c.pregunta, nombre: await nombreClienta(db, c.conversacion_id),
      })));
      consultaId = m.tipo === "text" ? await elegirConsulta(llamar, modelo, candidatas, m.texto) : null;
      if (!consultaId) {
        await mensajero.texto(telefonoSalon, m.from,
          `¿Sobre cuál consulta es?\n${candidatas.map((c) => `• ${c.nombre}: ${unaLinea(c.pregunta, 80)}`).join("\n")}\n\n` +
          `Desliza la consulta y responde ahí.`);
        return true;
      }
    }
  }

  if (m.tipo !== "text") {
    await mensajero.texto(telefonoSalon, m.from, "Por ahora solo puedo leer mensajes de texto.");
    return true;
  }

  // 2. Guardar la respuesta y que el agente continúe con la clienta
  const r = await responderConsulta(db, mensajero, salon, persona, consultaId!, m.texto, continuar, m.id, ahora);
  if (r.ok) await mensajero.reaccion(telefonoSalon, m.from, m.id, "✅");
  else if (r.motivo) await mensajero.texto(telefonoSalon, m.from, `⚠️ ${r.motivo}`);
  return true;
}

/** Guarda la respuesta del personal a una consulta y hace que el agente continúe con la clienta. */
export async function responderConsulta(
  db: Cliente, mensajero: Mensajero, salon: Fila, persona: Fila, consultaId: string, texto: string,
  continuar: Continuar, whatsappId?: string, ahora = new Date(),
): Promise<{ ok: boolean; motivo?: string; mensaje_a_clienta?: string; nota?: string }> {
  const [consulta] = await leer(db.from("consultas").select("*").eq("id", consultaId).eq("salon_id", salon.id));
  if (!consulta) return { ok: false, motivo: "No encontré esa consulta." };
  const nota = `${persona.nombre.split(" ")[0]} respondió a tu consulta "${consulta.pregunta}": "${texto}"`;
  const guardado = await db.from("mensajes")
    .insert({ conversacion_id: consulta.conversacion_id, rol: "persona", texto: nota, whatsapp_id: whatsappId ?? null })
    .select("id").single();
  if (guardado.error) return { ok: false }; // ya lo habíamos recibido (Meta lo reenvió)

  await db.from("consultas").update({
    estado: "respondida",
    respuesta: consulta.respuesta ? `${consulta.respuesta}\n${texto}` : texto,
    respondida_en: ahora.toISOString(),
  }).eq("id", consultaId);

  const respuestaAgente = await continuar(consulta.conversacion_id);
  if (!respuestaAgente) return { ok: true };
  const [conv] = await leer(db.from("conversaciones").select("clienta_id").eq("id", consulta.conversacion_id));
  const [clienta] = await leer(db.from("clientas").select("nombre, telefono").eq("id", conv.clienta_id));
  const enviado = await mensajero.texto(salon.whatsapp_phone_number_id, clienta.telefono, respuestaAgente);
  if (!enviado) {
    return { ok: false, motivo: `No pude escribirle a ${clienta.nombre ?? clienta.telefono}. Si no ha escrito en 24 horas, WhatsApp no lo permite.` };
  }
  // A quien respondió se le muestra el mensaje exacto que le llegó a la clienta
  const copia = `📤 Le mandé a ${clienta.nombre ?? clienta.telefono}:\n«${respuestaAgente}»`;
  if (await mensajero.texto(salon.whatsapp_phone_number_id, persona.telefono_whatsapp, copia)) {
    await db.from("mensajes_admin").insert({ salon_id: salon.id, estilista_id: persona.id, rol: "asistente", texto: copia });
  }
  return {
    ok: true, mensaje_a_clienta: respuestaAgente,
    nota: "El mensaje exacto ya se le mostró a la persona. No lo repitas ni lo reformules, y no digas que tú lo escribiste: lo escribió el agente de clientas.",
  };
}

// ----- _shared/cambios.ts -----
// =============================================================
// Cambios de configuración del salón, con registro para deshacer.
// El asistente solo puede tocar las tablas y columnas de esta lista,
// y solo registros que pertenezcan a su salón.
// =============================================================

interface DefTabla {
  columnas: string[];                       // columnas que se pueden escribir
  clave: string[];                          // cómo se identifica un registro
  dueño: "salon" | "estilista" | "servicio"; // cómo se comprueba que es de este salón
  borrar: "borrar" | "desactivar" | "no";   // qué significa "borrar"
  campoActivo?: string;
}

export const TABLAS: Record<string, DefTabla> = {
  salones: {
    columnas: ["nombre", "direccion", "telefono", "anticipo_monto", "dias_limite_anticipo", "tolerancia_minutos", "horas_cancelacion",
      "intervalo_minutos", "instrucciones_agente", "horas_recordatorio", "ofrecer_horarios", "mostrar_estilistas"],
    clave: ["id"], dueño: "salon", borrar: "no",
  },
  estilistas: {
    columnas: ["nombre", "puesto", "activa", "max_minutos_dia", "telefono_whatsapp", "recibe_avisos", "google_calendar_id"],
    clave: ["id"], dueño: "salon", borrar: "desactivar", campoActivo: "activa",
  },
  servicios: {
    columnas: ["nombre", "categoria", "precio", "nota_precio", "activo", "extra"],
    clave: ["id"], dueño: "salon", borrar: "desactivar", campoActivo: "activo",
  },
  servicios_estilista: {
    columnas: ["servicio_id", "estilista_id", "duracion_minutos", "duracion_minima", "precio_especial"],
    clave: ["servicio_id", "estilista_id"], dueño: "servicio", borrar: "borrar",
  },
  horarios: {
    columnas: ["estilista_id", "dia_semana", "hora_inicio", "hora_fin", "vigente_desde", "vigente_hasta"],
    clave: ["id"], dueño: "estilista", borrar: "borrar",
  },
  fechas_especiales: {
    columnas: ["estilista_id", "fecha", "cerrado", "hora_inicio", "hora_fin", "motivo"],
    clave: ["id"], dueño: "salon", borrar: "borrar",
  },
  recursos: {
    columnas: ["nombre", "cantidad"],
    clave: ["id"], dueño: "salon", borrar: "borrar",
  },
  servicios_recursos: {
    columnas: ["servicio_id", "recurso_id"],
    clave: ["servicio_id", "recurso_id"], dueño: "servicio", borrar: "borrar",
  },
  descansos: {
    columnas: ["estilista_id", "nombre", "duracion_minutos", "inicio_desde", "inicio_hasta", "dias_semana"],
    clave: ["id"], dueño: "estilista", borrar: "borrar",
  },
  reglas: {
    columnas: ["tipo", "estilista_id", "servicio_id", "minutos", "cantidad", "dias_semana", "hora_desde", "hora_hasta", "nota", "activa", "vigente_desde", "vigente_hasta"],
    clave: ["id"], dueño: "salon", borrar: "borrar",
  },
};

export interface Operacion {
  tabla: string;
  accion: "crear" | "editar" | "borrar";
  clave?: Record<string, string>; // para editar/borrar (ej. {"id": "..."} o {"servicio_id": "...", "estilista_id": "..."})
  datos?: Record<string, unknown>; // para crear/editar
}

// deno-lint-ignore no-explicit-any
const filtrar = (consulta: any, clave: Record<string, unknown>): any =>
  Object.entries(clave).reduce((q, [c, v]) => q.eq(c, v), consulta);

/** Comprueba que un registro (o los ids que se le quieren poner) pertenecen al salón. */
async function perteneceAlSalon(db: Cliente, salonId: string, def: DefTabla, tabla: string, fila: Fila): Promise<boolean> {
  const mismo = async (t: string, id: unknown) =>
    id == null || (await leer(db.from(t).select("salon_id").eq("id", id)))[0]?.salon_id === salonId;
  if (tabla === "salones") return fila.id === salonId;
  if (def.dueño === "salon" && "salon_id" in fila && fila.salon_id !== salonId) return false;
  return (await mismo("estilistas", fila.estilista_id)) &&
    (await mismo("servicios", fila.servicio_id)) &&
    (await mismo("recursos", fila.recurso_id));
}

/** Aplica un grupo de cambios. Se detiene en el primer error; lo aplicado queda registrado (y se puede deshacer). */
export async function aplicarCambios(
  db: Cliente, salonId: string, estilistaId: string | null, ops: Operacion[], resumen: string,
): Promise<{ ok: boolean; grupo: string; aplicados: number; error?: string }> {
  const grupo = crypto.randomUUID();
  let aplicados = 0;
  const registrar = (op: Operacion, accion: string, clave: Fila, antes: Fila | null, despues: Fila | null) =>
    db.from("cambios").insert({
      salon_id: salonId, estilista_id: estilistaId, grupo, resumen, tabla: op.tabla, accion, clave, antes, despues,
    });

  for (const op of ops) {
    const def = TABLAS[op.tabla];
    const fallo = (error: string) => ({ ok: false, grupo, aplicados, error: `Cambio ${aplicados + 1} (${op.tabla}): ${error}` });
    if (!def) return fallo("no se puede modificar esa tabla");

    const datos: Fila = {};
    for (const [c, v] of Object.entries(op.datos ?? {})) {
      if (!def.columnas.includes(c)) return fallo(`la columna "${c}" no se puede modificar`);
      datos[c] = v;
    }

    if (op.accion === "crear") {
      if (op.tabla === "salones") return fallo("no se pueden crear salones");
      if (def.dueño === "salon") datos.salon_id = salonId;
      if (!(await perteneceAlSalon(db, salonId, def, op.tabla, datos))) return fallo("hace referencia a algo de otro salón");
      const { data, error } = await db.from(op.tabla).insert(datos).select("*").single();
      if (error) return fallo(error.message);
      const clave = Object.fromEntries(def.clave.map((c) => [c, data[c]]));
      await registrar(op, "crear", clave, null, data);
    } else {
      if (!op.clave || def.clave.some((c) => !op.clave![c])) return fallo(`falta la clave (${def.clave.join(", ")})`);
      const [antes] = await leer(filtrar(db.from(op.tabla).select("*"), op.clave));
      if (!antes) return fallo("no encontré ese registro");
      if (!(await perteneceAlSalon(db, salonId, def, op.tabla, antes))) return fallo("ese registro es de otro salón");

      if (op.accion === "editar") {
        if (!(await perteneceAlSalon(db, salonId, def, op.tabla, { ...antes, ...datos }))) {
          return fallo("hace referencia a algo de otro salón");
        }
        const { data, error } = await filtrar(db.from(op.tabla).update(datos), op.clave).select("*").single();
        if (error) return fallo(error.message);
        await registrar(op, "editar", op.clave, antes, data);
      } else if (op.accion === "borrar") {
        if (def.borrar === "no") return fallo("eso no se puede borrar");
        if (def.borrar === "desactivar") {
          const { data, error } = await filtrar(db.from(op.tabla).update({ [def.campoActivo!]: false }), op.clave)
            .select("*").single();
          if (error) return fallo(error.message);
          await registrar(op, "desactivar", op.clave, antes, data);
        } else {
          const { error } = await filtrar(db.from(op.tabla).delete(), op.clave);
          if (error) return fallo(error.message);
          await registrar(op, "borrar", op.clave, antes, null);
        }
      } else {
        return fallo(`acción desconocida "${op.accion}"`);
      }
    }
    aplicados++;
  }
  return { ok: true, grupo, aplicados };
}

/** Deshace un grupo de cambios (en orden inverso). */
export async function deshacerCambios(db: Cliente, salonId: string, grupo: string, ahora = new Date()) {
  const cambios = (await leer(db.from("cambios").select("*").eq("salon_id", salonId).eq("grupo", grupo)))
    .filter((c) => !c.deshecho_en)
    .sort((a, b) => (a.creado_en < b.creado_en ? 1 : -1));
  if (!cambios.length) return { ok: false, error: "No encontré esos cambios (o ya se deshicieron)." };

  for (const c of cambios) {
    const columnas = [...TABLAS[c.tabla].columnas, ...TABLAS[c.tabla].clave, "salon_id"];
    const soloColumnas = (f: Fila) => Object.fromEntries(Object.entries(f).filter(([k]) => columnas.includes(k)));
    let error;
    if (c.accion === "crear") ({ error } = await filtrar(db.from(c.tabla).delete(), c.clave));
    else if (c.accion === "borrar") ({ error } = await db.from(c.tabla).insert(soloColumnas(c.antes)));
    else ({ error } = await filtrar(db.from(c.tabla).update(soloColumnas(c.antes)), c.clave));
    if (error) return { ok: false, error: `No pude deshacer un cambio en ${c.tabla}: ${error.message}` };
    await db.from("cambios").update({ deshecho_en: ahora.toISOString() }).eq("id", c.id);
  }
  return { ok: true, deshechos: cambios.length };
}

/** Foto completa de la configuración del salón, para que el asistente razone sobre ella. */
export async function verConfiguracion(db: Cliente, salonId: string, hoy: string) {
  const [salon] = await leer(db.from("salones").select("*").eq("id", salonId));
  const [estilistas, servicios, recursos, especiales, reglas] = await Promise.all([
    leer(db.from("estilistas").select("id, nombre, puesto, activa, max_minutos_dia, telefono_whatsapp, recibe_avisos, es_admin, google_calendar_id").eq("salon_id", salonId)),
    leer(db.from("servicios").select("id, nombre, categoria, precio, nota_precio, activo, extra").eq("salon_id", salonId)),
    leer(db.from("recursos").select("id, nombre, cantidad").eq("salon_id", salonId)),
    leer(db.from("fechas_especiales").select("*").eq("salon_id", salonId).gte("fecha", hoy)),
    leer(db.from("reglas").select("*").eq("salon_id", salonId)),
  ]);
  const idsE = estilistas.map((e) => e.id), idsS = servicios.map((s) => s.id);
  const [asignaciones, usos, horarios, descansos] = await Promise.all([
    leer(db.from("servicios_estilista").select("*").in("servicio_id", idsS)),
    leer(db.from("servicios_recursos").select("*").in("servicio_id", idsS)),
    leer(db.from("horarios").select("*").in("estilista_id", idsE)),
    leer(db.from("descansos").select("*").in("estilista_id", idsE)),
  ]);
  const nombre = (id: string) => estilistas.find((e) => e.id === id)?.nombre;
  return {
    salon: {
      id: salon.id, nombre: salon.nombre, direccion: salon.direccion, telefono: salon.telefono,
      anticipo_monto: salon.anticipo_monto, tolerancia_minutos: salon.tolerancia_minutos,
      horas_cancelacion: salon.horas_cancelacion, intervalo_minutos: salon.intervalo_minutos,
      horas_recordatorio: salon.horas_recordatorio, instrucciones_agente: salon.instrucciones_agente,
    },
    estilistas,
    servicios: servicios.map((s) => ({
      ...s,
      quien_lo_hace: asignaciones.filter((a) => a.servicio_id === s.id).map((a) => ({
        estilista_id: a.estilista_id, estilista: nombre(a.estilista_id),
        duracion_minutos: a.duracion_minutos, duracion_minima: a.duracion_minima, precio_especial: a.precio_especial,
      })),
      recursos: usos.filter((u) => u.servicio_id === s.id).map((u) => u.recurso_id),
    })),
    recursos,
    horarios: horarios.filter((h) => !h.vigente_hasta || h.vigente_hasta >= hoy)
      .map((h) => ({ ...h, estilista: nombre(h.estilista_id) })),
    fechas_especiales: especiales.map((f) => ({ ...f, estilista: f.estilista_id ? nombre(f.estilista_id) : "todo el salón" })),
    descansos: descansos.map((d) => ({ ...d, estilista: nombre(d.estilista_id) })),
    reglas: reglas.map((r) => {
      const servicio = servicios.find((s) => s.id === r.servicio_id)?.nombre;
      return { ...r, explicacion: describirRegla(reglaDeFila(r), servicio, nombre(r.estilista_id)) };
    }),
  };
}

// ----- _shared/pdf.ts -----
// =============================================================
// Maquetador de PDF sencillo y limpio (títulos, párrafos, viñetas,
// listas de precios con puntos guía y cuadros para copiar).
// Lo usan el resumen de configuración y la guía del asistente.
// En el texto, **así** se escribe en negrita.
// =============================================================

export type Bloque =
  | { tipo: "titulo"; texto: string }
  | { tipo: "subtitulo"; texto: string }
  | { tipo: "seccion"; texto: string }
  | { tipo: "subseccion"; texto: string }
  | { tipo: "parrafo"; texto: string }
  | { tipo: "vineta"; texto: string; nivel?: number }
  | { tipo: "ejemplo"; texto: string }
  | { tipo: "fila"; izq: string; der: string; detalle?: string }
  | { tipo: "nota"; texto: string }
  | { tipo: "cuadro"; texto: string }
  | { tipo: "nueva_pagina" };

const ANCHO = 612, ALTO = 792, MARGEN = 64, INFERIOR = 60;

export async function crearPdf(bloques: Bloque[], pie: string): Promise<Uint8Array> {
  // deno-lint-ignore no-explicit-any
  const lib: any = (globalThis as any).__pdfLib ?? await import("npm:pdf-lib@1.17.1"); // __pdfLib: solo en pruebas
  const { PDFDocument, StandardFonts, rgb } = lib;
  const doc = await PDFDocument.create();
  const F = {
    normal: await doc.embedFont(StandardFonts.Helvetica),
    negrita: await doc.embedFont(StandardFonts.HelveticaBold),
    cursiva: await doc.embedFont(StandardFonts.HelveticaOblique),
  };
  const NEGRO = rgb(0.1, 0.1, 0.1), GRIS = rgb(0.42, 0.42, 0.42), LINEA = rgb(0.82, 0.82, 0.82), FONDO = rgb(0.96, 0.95, 0.97);

  // Las fuentes del PDF no tienen emojis ni algunos símbolos: se quitan
  const limpiar = (t: string) =>
    [...t].map((ch) => (ch.charCodeAt(0) < 256 || "–—“”‘’•…€".includes(ch) ? ch : "")).join("").replace(/ {2,}/g, " ");

  // deno-lint-ignore no-explicit-any
  let pagina: any = doc.addPage([ANCHO, ALTO]);
  let y = ALTO - MARGEN;
  const nuevaPagina = () => { pagina = doc.addPage([ANCHO, ALTO]); y = ALTO - MARGEN; };
  const espacio = (alto: number) => { if (y - alto < INFERIOR) nuevaPagina(); };

  type Palabra = { t: string; f: unknown; pegada: boolean }; // pegada = sin espacio antes (ej. la coma después de una negrita)
  // deno-lint-ignore no-explicit-any
  const ancho = (w: Palabra, size: number) => (w.f as any).widthOfTextAtSize(w.t, size);
  // deno-lint-ignore no-explicit-any
  const espacioDe = (w: Palabra, size: number) => (w.pegada ? 0 : (w.f as any).widthOfTextAtSize(" ", size));

  /** Parte un texto con **negritas** en renglones que quepan en el ancho. */
  // deno-lint-ignore no-explicit-any
  function renglones(texto: string, size: number, maximo: number, base: any): Palabra[][] {
    const palabras: Palabra[] = [];
    let hayEspacio = true;
    limpiar(texto).split("**").forEach((parte, i) => {
      const f = i % 2 ? F.negrita : base;
      for (const p of parte.split(/(\s+)/)) {
        if (!p) continue;
        if (/^\s+$/.test(p)) { hayEspacio = true; continue; }
        palabras.push({ t: p, f, pegada: palabras.length > 0 && !hayEspacio });
        hayEspacio = false;
      }
    });
    const lineas: Palabra[][] = [];
    let actual: Palabra[] = [], largo = 0;
    for (const w of palabras) {
      const a = ancho(w, size), esp = actual.length ? espacioDe(w, size) : 0;
      if (actual.length && largo + esp + a > maximo && !w.pegada) { lineas.push(actual); actual = []; largo = 0; }
      largo += (actual.length ? espacioDe(w, size) : 0) + a;
      actual.push(w);
    }
    if (actual.length) lineas.push(actual);
    return lineas;
  }
  function dibujar(linea: Palabra[], x: number, yy: number, size: number, color: unknown) {
    let cx = x;
    linea.forEach((w, i) => {
      if (i) cx += espacioDe(w, size);
      pagina.drawText(w.t, { x: cx, y: yy, size, font: w.f, color });
      cx += ancho(w, size);
    });
  }
  // deno-lint-ignore no-explicit-any
  function escribir(texto: string, x: number, size: number, base: any, color: unknown, maximo = ANCHO - MARGEN - x, interlineado = 1.45, centrado = false) {
    for (const linea of renglones(texto, size, maximo, base)) {
      espacio(size * interlineado);
      y -= size * interlineado;
      const total = linea.reduce((s, w, i) => s + ancho(w, size) + (i ? espacioDe(w, size) : 0), 0);
      dibujar(linea, centrado ? (ANCHO - total) / 2 : x, y, size, color);
    }
  }

  for (let i = 0; i < bloques.length; i++) {
    const b = bloques[i];
    switch (b.tipo) {
      case "titulo":
        escribir(b.texto.toUpperCase(), MARGEN, 17, F.negrita, NEGRO, ANCHO - 2 * MARGEN, 1.3, true);
        y -= 4;
        break;
      case "subtitulo":
        escribir(b.texto, MARGEN, 10, F.cursiva, GRIS, ANCHO - 2 * MARGEN, 1.5, true);
        y -= 10;
        pagina.drawLine({ start: { x: MARGEN, y }, end: { x: ANCHO - MARGEN, y }, thickness: 0.6, color: LINEA });
        y -= 6;
        break;
      case "seccion":
        espacio(70); // que el título no quede solo al final de la hoja
        y -= 16;
        escribir(b.texto, MARGEN, 14, F.negrita, NEGRO);
        y -= 4;
        break;
      case "subseccion":
        espacio(50);
        y -= 8;
        escribir(b.texto, MARGEN, 11, F.negrita, NEGRO);
        y -= 1;
        break;
      case "parrafo":
        escribir(b.texto, MARGEN, 10.5, F.normal, NEGRO);
        y -= 6;
        break;
      case "vineta": {
        const x = MARGEN + 14 + (b.nivel ?? 0) * 16;
        espacio(16);
        const antes = y;
        escribir(b.texto, x, 10.5, F.normal, NEGRO);
        pagina.drawText(b.nivel ? "–" : "•", { x: x - 11, y: antes - 10.5 * 1.45, size: 10.5, font: F.normal, color: GRIS });
        y -= 3;
        break;
      }
      case "ejemplo": {
        const x = MARGEN + 28;
        const inicio = y;
        escribir(`“${b.texto}”`, x, 10.5, F.cursiva, rgb(0.25, 0.25, 0.25));
        pagina.drawLine({ start: { x: x - 9, y: Math.min(inicio - 3, y + 14) }, end: { x: x - 9, y: y - 2 }, thickness: 1.5, color: LINEA });
        y -= 4;
        break;
      }
      case "fila": {
        espacio(b.detalle ? 30 : 17);
        const size = 10.5;
        y -= size * 1.45;
        const izq = limpiar(b.izq), der = limpiar(b.der);
        const anchoDer = F.negrita.widthOfTextAtSize(der, size);
        pagina.drawText(izq, { x: MARGEN, y, size, font: F.normal, color: NEGRO });
        pagina.drawText(der, { x: ANCHO - MARGEN - anchoDer, y, size, font: F.negrita, color: NEGRO });
        // Puntos guía entre el nombre y el precio
        const desde = MARGEN + F.normal.widthOfTextAtSize(izq, size) + 6, hasta = ANCHO - MARGEN - anchoDer - 6;
        for (let px = desde; px < hasta; px += 4) pagina.drawText(".", { x: px, y, size: 8, font: F.normal, color: LINEA });
        if (b.detalle) escribir(b.detalle, MARGEN + 10, 9, F.normal, GRIS, undefined, 1.4);
        y -= 3;
        break;
      }
      case "nota":
        escribir(b.texto, MARGEN, 9, F.cursiva, GRIS, undefined, 1.45);
        y -= 4;
        break;
      case "cuadro": {
        // Texto para copiar: va en un recuadro gris claro (puede ocupar varias hojas)
        const size = 9.5, alto = size * 1.5, x = MARGEN + 12, anchoCuadro = ANCHO - 2 * MARGEN - 24;
        const parrafos = limpiar(b.texto).split("\n");
        y -= 8;
        for (const p of parrafos) {
          const lineas: Palabra[][] = p.trim() ? renglones(p, size, anchoCuadro, F.normal) : [[]];
          for (const linea of lineas) {
            if (y - alto < INFERIOR) nuevaPagina();
            pagina.drawRectangle({ x: MARGEN, y: y - alto, width: ANCHO - 2 * MARGEN, height: alto, color: FONDO });
            y -= alto;
            dibujar(linea, x, y + 4, size, NEGRO);
          }
        }
        y -= 8;
        break;
      }
      case "nueva_pagina":
        nuevaPagina();
        break;
    }
  }

  const paginas = doc.getPages();
  // deno-lint-ignore no-explicit-any
  paginas.forEach((p: any, i: number) => {
    const t = limpiar(`${pie}   ·   ${i + 1} de ${paginas.length}`);
    p.drawText(t, { x: (ANCHO - F.normal.widthOfTextAtSize(t, 8)) / 2, y: 30, size: 8, font: F.normal, color: GRIS });
  });
  return await doc.save();
}

// ----- _shared/resumen.ts -----
// =============================================================
// Resumen en PDF de toda la configuración del salón, para que la dueña
// lo revise de un vistazo (mientras no exista la app).
// Usa la misma información que ve el asistente (verConfiguracion).
// =============================================================

export const DIAS_LARGOS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MESES_RESUMEN = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const SEMANA = [1, 2, 3, 4, 5, 6, 0]; // de lunes a domingo

export const hora12 = (h: string | null) => {
  if (!h) return "";
  const [hh, mm] = h.split(":").map(Number);
  const sufijo = hh < 12 ? "a.m." : "p.m.";
  const h12 = hh % 12 || 12;
  return `${h12}${mm ? `:${String(mm).padStart(2, "0")}` : ""} ${sufijo}`;
};
export const duracionTexto = (min: number | null) => {
  if (!min) return "";
  const h = Math.floor(min / 60), m = min % 60;
  return h && m ? `${h} h ${m} min` : h ? `${h} h` : `${m} min`;
};
const dinero = (v: unknown) => (v === null || v === undefined || v === "" ? null : `$${Number(v).toLocaleString("es-MX")}`);
export const fechaTexto = (f: string) => {
  const [y, m, d] = f.split("-").map(Number);
  return `${DIAS_LARGOS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} de ${MESES_RESUMEN[m - 1]}`;
};
export const unirConY = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} y ${xs.at(-1)}`);
const mayuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** "Lunes a jueves: 10:30 a.m. a 7 p.m." agrupando días seguidos con el mismo horario. */
function horarioEnTexto(turnos: Map<number, string>): string[] {
  const lineas: string[] = [];
  let i = 0;
  while (i < SEMANA.length) {
    const t = turnos.get(SEMANA[i]);
    if (!t) { i++; continue; }
    let j = i;
    while (j + 1 < SEMANA.length && turnos.get(SEMANA[j + 1]) === t) j++;
    const dias = j === i ? DIAS_LARGOS[SEMANA[i]] : j === i + 1 ? `${DIAS_LARGOS[SEMANA[i]]} y ${DIAS_LARGOS[SEMANA[j]]}` : `${DIAS_LARGOS[SEMANA[i]]} a ${DIAS_LARGOS[SEMANA[j]]}`;
    lineas.push(`**${mayuscula(dias)}:** ${t}`);
    i = j + 1;
  }
  const descansa = SEMANA.filter((d) => !turnos.has(d)).map((d) => DIAS_LARGOS[d]);
  if (descansa.length) lineas.push(`**Descansa:** ${unirConY(descansa)}`);
  return lineas;
}

/** Arma el contenido del resumen. */
export async function bloquesResumen(db: Cliente, salonId: string, hoy: string): Promise<Bloque[]> {
  // deno-lint-ignore no-explicit-any
  const c: any = await verConfiguracion(db, salonId, hoy);
  const galeria = await leer(db.from("galeria").select("id").eq("salon_id", salonId).eq("activa", true));
  const B: Bloque[] = [];
  const s = c.salon;
  const corto = (n?: string) => (n ?? "").split(" ")[0];
  // deno-lint-ignore no-explicit-any
  const activas = c.estilistas.filter((e: any) => e.activa);

  B.push({ tipo: "titulo", texto: `${s.nombre} — Configuración` });
  B.push({ tipo: "subtitulo", texto: `Así está configurado tu salón al ${fechaTexto(hoy)}. Si algo está mal, dile a tu asistente qué cambiar.` });

  B.push({ tipo: "seccion", texto: "Datos del salón" });
  B.push({ tipo: "parrafo", texto: `**Dirección:** ${s.direccion ?? "sin registrar"}` });
  B.push({ tipo: "parrafo", texto: `**Teléfono:** ${s.telefono ?? "sin registrar"}` });

  B.push({ tipo: "seccion", texto: "Políticas" });
  B.push({ tipo: "vineta", texto: `**Anticipo:** ${dinero(s.anticipo_monto) ?? "no se pide"}` });
  B.push({ tipo: "vineta", texto: `**Tolerancia:** ${s.tolerancia_minutos ? `${s.tolerancia_minutos} minutos` : "sin definir"}` });
  B.push({ tipo: "vineta", texto: `**Cancelaciones y cambios:** ${s.horas_cancelacion ? `con menos de ${s.horas_cancelacion} horas de anticipación se pierde el anticipo` : "sin definir"}` });
  B.push({ tipo: "vineta", texto: `**Recordatorio a las clientas:** ${s.horas_recordatorio ? `${s.horas_recordatorio} horas antes de su cita` : "no se manda"}` });
  B.push({ tipo: "vineta", texto: `**Horarios que se ofrecen:** cada ${s.intervalo_minutos} minutos` });

  B.push({ tipo: "seccion", texto: "El equipo y sus horarios" });
  for (const e of activas) {
    B.push({ tipo: "subseccion", texto: e.nombre });
    const datos = [
      e.puesto ? mayuscula(e.puesto) : null,
      e.max_minutos_dia ? `Máximo ${duracionTexto(e.max_minutos_dia)} de citas al día` : null,
      e.es_admin ? "Administra el salón" : null,
      e.recibe_avisos ? "Recibe las consultas del agente" : null,
    ].filter(Boolean);
    if (datos.length) B.push({ tipo: "nota", texto: datos.join(" · ") });

    // deno-lint-ignore no-explicit-any
    const suyos = c.horarios.filter((h: any) => h.estilista_id === e.id);
    if (!suyos.length) B.push({ tipo: "parrafo", texto: "Sin horario registrado: no se le pueden agendar citas." });
    // El horario puede cambiar en ciertas fechas: se parte en periodos y en cada uno se muestra la semana completa
    const sumar = (f: string, n: number) => { const [a, m, d] = f.split("-").map(Number); return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10); };
    const cortes = [...new Set(suyos.flatMap((h: { vigente_desde: string | null; vigente_hasta: string | null }) =>
      [h.vigente_desde, h.vigente_hasta ? sumar(h.vigente_hasta, 1) : null]).filter((f: string | null) => f && f > hoy))].sort() as string[];
    const inicios = [hoy, ...cortes];
    const periodos = inicios.map((ini, k) => ({ ini, fin: k + 1 < inicios.length ? sumar(inicios[k + 1], -1) : null }));
    const varios = periodos.length > 1;
    for (const { ini, fin } of periodos) {
      // deno-lint-ignore no-explicit-any
      const aplican = suyos.filter((h: any) => (!h.vigente_desde || h.vigente_desde <= ini) && (!h.vigente_hasta || h.vigente_hasta >= ini));
      if (!aplican.length) continue;
      if (varios) {
        const etiqueta = ini === hoy ? (fin ? `Hasta el ${fechaTexto(fin)}` : "Horario") : fin ? `Del ${fechaTexto(ini)} al ${fechaTexto(fin)}` : `A partir del ${fechaTexto(ini)}`;
        B.push({ tipo: "parrafo", texto: `${etiqueta}:` });
      }
      const turnos = new Map<number, string>();
      for (const h of aplican) {
        const t = `${hora12(h.hora_inicio)} a ${hora12(h.hora_fin)}`;
        turnos.set(h.dia_semana, turnos.has(h.dia_semana) ? `${turnos.get(h.dia_semana)} y ${t}` : t);
      }
      for (const l of horarioEnTexto(turnos)) B.push({ tipo: "vineta", texto: l });
    }
    // deno-lint-ignore no-explicit-any
    for (const d of c.descansos.filter((x: any) => x.estilista_id === e.id)) {
      B.push({ tipo: "vineta", texto: `**${mayuscula(d.nombre ?? "Descanso")}:** ${duracionTexto(d.duracion_minutos)}, empezando entre ${hora12(d.inicio_desde)} y ${hora12(d.inicio_hasta)}` +
        (d.dias_semana?.length ? ` (${unirConY(d.dias_semana.map((x: number) => DIAS_LARGOS[x]))})` : "") });
    }
  }

  B.push({ tipo: "seccion", texto: "Servicios y precios" });
  B.push({ tipo: "nota", texto: "Debajo de cada servicio: quién lo hace y cuánto tarda con cada una." });
  // deno-lint-ignore no-explicit-any
  const servicios = c.servicios.filter((x: any) => x.activo);
  const categorias = [...new Set(servicios.map((x: { categoria: string | null }) => x.categoria ?? "Otros"))] as string[];
  for (const cat of categorias.sort()) {
    B.push({ tipo: "subseccion", texto: cat });
    // deno-lint-ignore no-explicit-any
    for (const sv of servicios.filter((x: any) => (x.categoria ?? "Otros") === cat).sort((a: any, b: any) => a.nombre.localeCompare(b.nombre))) {
      // deno-lint-ignore no-explicit-any
      const q = sv.quien_lo_hace as any[];
      const durs = new Set(q.map((x) => `${x.duracion_minutos}|${x.duracion_minima ?? ""}`));
      const minimo = (x: { duracion_minima: number | null }) => (x.duracion_minima ? ` (mínimo ${duracionTexto(x.duracion_minima)})` : "");
      const detalle = !q.length ? "Nadie lo tiene asignado: no se puede agendar"
        : durs.size === 1 ? `${unirConY(q.map((x) => corto(x.estilista)))} · ${duracionTexto(q[0].duracion_minutos)}${minimo(q[0])}`
        : q.map((x) => `${corto(x.estilista)} ${duracionTexto(x.duracion_minutos)}${minimo(x)}`).join(" · ");
      const especiales = q.filter((x) => x.precio_especial).map((x) => `con ${corto(x.estilista)} cuesta ${dinero(x.precio_especial)}`);
      B.push({
        tipo: "fila", izq: sv.nombre, der: dinero(sv.precio) ?? "Se cotiza",
        detalle: [sv.nota_precio, detalle, ...especiales].filter(Boolean).join(" — "),
      });
    }
  }
  // deno-lint-ignore no-explicit-any
  const inactivos = c.servicios.filter((x: any) => !x.activo);
  // deno-lint-ignore no-explicit-any
  if (inactivos.length) B.push({ tipo: "nota", texto: `Desactivados (no se ofrecen): ${inactivos.map((x: any) => x.nombre).join(", ")}.` });

  B.push({ tipo: "seccion", texto: "Reglas de agenda" });
  B.push({ tipo: "nota", texto: "El sistema las respeta siempre al ofrecer horarios; nunca agenda algo que no las cumpla." });
  for (const r of c.recursos) {
    // deno-lint-ignore no-explicit-any
    const usan = servicios.filter((x: any) => x.recursos.includes(r.id)).map((x: any) => x.nombre);
    B.push({ tipo: "vineta", texto: `**${r.nombre}:** hay ${r.cantidad}, así que no se agendan más de ${r.cantidad} citas al mismo tiempo de: ${usan.join(", ")}.` });
  }
  // deno-lint-ignore no-explicit-any
  for (const r of c.reglas.filter((r: any) => r.activa)) {
    B.push({ tipo: "vineta", texto: r.explicacion + (r.nota ? ` A las clientas se les dice: “${r.nota}”` : "") });
  }
  // deno-lint-ignore no-explicit-any
  if (!c.recursos.length && !c.reglas.some((r: any) => r.activa)) B.push({ tipo: "parrafo", texto: "Ninguna." });

  B.push({ tipo: "seccion", texto: "Días especiales" });
  if (!c.fechas_especiales.length) B.push({ tipo: "parrafo", texto: "Ninguno próximo." });
  // deno-lint-ignore no-explicit-any
  for (const f of [...c.fechas_especiales].sort((a: any, b: any) => a.fecha.localeCompare(b.fecha))) {
    const quien = f.estilista === "todo el salón" ? "Todo el salón" : corto(f.estilista);
    const que = f.cerrado ? "no se trabaja" : f.hora_inicio ? `se trabaja de ${hora12(f.hora_inicio)} a ${hora12(f.hora_fin)}` : `cierra a las ${hora12(f.hora_fin)}`;
    B.push({ tipo: "vineta", texto: `**${mayuscula(fechaTexto(f.fecha))}:** ${quien} ${que}${f.motivo ? ` (${f.motivo})` : ""}` });
  }

  B.push({ tipo: "seccion", texto: "Instrucciones para el agente de clientas" });
  const instrucciones = String(s.instrucciones_agente ?? "").trim();
  if (!instrucciones) B.push({ tipo: "parrafo", texto: "Ninguna por ahora. Puedes pedirle a tu asistente que el agente hable de cierta forma o siga alguna indicación." });
  for (const p of instrucciones.split("\n")) if (p.trim()) B.push({ tipo: "parrafo", texto: p.trim() });

  B.push({ tipo: "seccion", texto: "Galería de ejemplos" });
  B.push({ tipo: "parrafo", texto: `${galeria.length === 1 ? "Hay 1 foto guardada" : `Hay ${galeria.length} fotos guardadas`}. Pídele a tu asistente “enséñame la galería” para verlas.` });
  return B;
}

export async function pdfResumen(db: Cliente, salonId: string, nombreSalon: string, hoy: string): Promise<Uint8Array> {
  return await crearPdf(await bloquesResumen(db, salonId, hoy), `${nombreSalon} · Configuración al ${fechaTexto(hoy)}`);
}

// ----- _shared/guia.ts -----
// =============================================================
// Guía de uso del asistente del salón (PDF) y texto para otra IA.
// Se arma con los datos reales del salón para que los ejemplos usen
// sus servicios y estilistas. Si se agregan funciones al asistente,
// hay que agregarlas aquí también.
// =============================================================

interface DatosGuia {
  salon: string;
  persona: string;
  estilistas: string[]; // nombres cortos
  servicios: { nombre: string; precio: number | null; categoria: string | null }[];
}

async function datosGuia(db: Cliente, salonId: string, persona: string): Promise<DatosGuia> {
  const [[salon], estilistas, servicios] = await Promise.all([
    leer(db.from("salones").select("nombre").eq("id", salonId)),
    leer(db.from("estilistas").select("nombre").eq("salon_id", salonId).eq("activa", true)),
    leer(db.from("servicios").select("nombre, precio, categoria").eq("salon_id", salonId).eq("activo", true)),
  ]);
  return {
    salon: salon?.nombre ?? "tu salón",
    persona,
    estilistas: estilistas.map((e) => String(e.nombre).split(" ")[0]),
    // deno-lint-ignore no-explicit-any
    servicios: servicios.map((s: any) => ({ nombre: s.nombre, precio: s.precio === null ? null : Number(s.precio), categoria: s.categoria })),
  };
}

/** Ejemplos con nombres reales (o genéricos si aún no hay datos). */
function ejemplos(d: DatosGuia) {
  const otra = d.estilistas.find((e) => e !== d.persona.split(" ")[0]) ?? d.estilistas[0] ?? "Mia";
  const conPrecio = d.servicios.find((s) => s.precio) ?? { nombre: "Gelish", precio: 150 };
  const servicio = conPrecio.nombre.replace(/\s*\(.*?\)/g, "");
  return { otra, servicio, precioNuevo: Math.round(((conPrecio.precio ?? 100) * 1.1) / 10) * 10 };
}

export async function bloquesGuia(db: Cliente, salonId: string, persona: string): Promise<Bloque[]> {
  const d = await datosGuia(db, salonId, persona);
  const { otra, servicio, precioNuevo } = ejemplos(d);
  const B: Bloque[] = [];
  const sec = (t: string) => B.push({ tipo: "seccion", texto: t });
  const sub = (t: string) => B.push({ tipo: "subseccion", texto: t });
  const p = (t: string) => B.push({ tipo: "parrafo", texto: t });
  const v = (t: string) => B.push({ tipo: "vineta", texto: t });
  const ej = (...ts: string[]) => ts.forEach((t) => B.push({ tipo: "ejemplo", texto: t }));
  const nota = (t: string) => B.push({ tipo: "nota", texto: t });

  B.push({ tipo: "titulo", texto: `${d.salon} — Guía de tu asistente` });
  B.push({ tipo: "subtitulo", texto: "Cómo configurar tu salón y manejar tus citas desde WhatsApp" });

  sec("Qué es");
  p(`Tu salón tiene dos asistentes en el mismo número de WhatsApp. El **agente de clientas** contesta a las clientas, da precios, agenda, mueve y cancela citas. **Tu asistente** te contesta solo a ti: con él configuras todo y manejas las citas. Le escribes como le escribirías a una recepcionista.`);
  p(`Todo lo que cambias con tu asistente lo usa el agente de clientas de inmediato. Por ejemplo, si subes un precio, la siguiente clienta que pregunte ya recibe el precio nuevo.`);

  sec("Cómo hablarle");
  v("**Escríbele normal o mándale audios.** También entiende fotos y PDFs.");
  v("**Una cosa a la vez.** Funciona mejor un tema por mensaje que una lista larga de cambios.");
  v("**Da datos exactos:** el nombre del servicio, el precio, la fecha (“el viernes 18”) y la hora.");
  v("**Siempre te confirma antes de cambiar algo.** Te explica cómo está ahora y cómo va a quedar. Hasta que respondas **sí**, no cambia nada.");
  v("**Todo se puede deshacer.** Si te equivocas, dile:");
  ej("Deshaz lo último");
  v("**En audios, di claro los nombres y los precios.** Tu asistente te los repite por escrito para que confirmes que entendió bien.");

  sec("Qué le puedes pedir");

  sub("Servicios y precios");
  ej(`Sube el ${servicio.toLowerCase()} a $${precioNuevo}`,
    `Agrega el servicio Soft gel, cuesta $350, lo hacen ${d.persona.split(" ")[0]} y ${otra} y tarda 2 horas`,
    `${otra} ya no hace pestañas`,
    "Ya no ofrezcas el retiro de gelish");
  nota("Si un servicio se cotiza, puede quedar sin precio fijo y con una nota (por ejemplo “según el largo”).");

  sub("Horarios, descansos y días libres");
  ej(`${otra} no viene el viernes 18`,
    "El 24 de diciembre cerramos a las 5",
    `A partir de enero ${otra} entra a las 9 de lunes a viernes`,
    `${otra} come una hora entre 12 y 3:30`);
  nota("Si el cambio choca con citas ya agendadas, tu asistente te dice cuáles son y te pregunta qué hacer con cada una.");

  sub("Reglas de agenda");
  p("Son reglas que el sistema respeta siempre, sin excepciones, al ofrecer horarios:");
  ej("Deja 15 minutos entre cada cita para limpiar",
    "Máximo 2 pestañas de volumen al día",
    `${otra} máximo 6 citas al día`,
    "El maquillaje solo los sábados, empezando a más tardar a las 12");
  nota("También están los recursos compartidos: por ejemplo, si solo hay 2 mesas de uñas, nunca se agendan 3 citas de uñas al mismo tiempo.");

  sub("Políticas del salón");
  ej("El anticipo ahora es de $150", "La tolerancia es de 10 minutos",
    "Si cancelan con menos de 24 horas pierden el anticipo", "Manda el recordatorio un día antes");

  sub("Cómo habla el agente de clientas");
  ej("Dile al agente que trate de usted a las clientas",
    "Que siempre recomiende el gelish con diseño cuando pregunten por uñas");
  nota("Estas indicaciones las sigue la IA, así que no son tan estrictas como las reglas de agenda. Para algo que nunca debe pasar, usa una regla de agenda.");

  sub("Citas");
  ej("¿Qué citas hay mañana?",
    `Agenda a Sofía el martes a las 4 para ${servicio.toLowerCase()} con ${otra}, su número es 55 1234 5678`,
    "Mueve la cita de Frida al jueves a la misma hora",
    "Cancela la cita de las 11 de hoy",
    "Marca como pagado el anticipo de Frida",
    "Avísale a Frida que hoy vamos 20 minutos tarde");
  nota("Cuando le avisas algo a una clienta, lo que ella conteste lo atiende el agente de clientas, que ya sabe de qué se trata.");

  sub("Consultas del agente");
  p("Cuando una clienta pregunta algo que el agente no sabe (un diseño especial, un precio que no está, un comprobante de pago), te llega un mensaje que empieza con **Consulta sobre…**. Contesta normal y el agente le responde a la clienta con sus palabras y sigue atendiéndola.");
  v("Si tienes varias consultas abiertas, **desliza el mensaje de la consulta** (responder) y escribe tu respuesta. Así nunca hay confusión.");
  v("Si la clienta mandó una foto, te llega con la consulta.");

  sub("Fotos de ejemplo (galería)");
  p("El agente les manda estas fotos a las clientas cuando preguntan cómo queda un servicio. Usa solo fotos de trabajos del salón.");
  v("Manda las fotos (a cada una le pone un pulgar arriba) y luego dile qué son:");
  ej("Guárdalas como ejemplo de gelish con diseño");
  ej("Enséñame la galería", "Quita la foto del rosa holográfico");

  sub("Listas de precios y documentos");
  p("Mándale un PDF o una foto de una lista (por ejemplo una lista nueva de precios) y pídele que la compare. Te dice qué es igual, qué cambia y qué falta, y no cambia nada hasta que confirmes.");
  ej("Compara estos precios con los que tienes");

  sub("Revisar cómo está todo");
  ej("Mándame cómo está todo configurado", "Mándame la guía", "Mándame el texto para otra IA");
  nota("El primero te manda un PDF con toda la configuración actual. Revísalo después de cambios grandes.");

  sec("Lo que todavía no puede hacer");
  v("Promociones, descuentos o paquetes automáticos.");
  v("Mandar mensajes a muchas clientas a la vez (felicitaciones, campañas).");
  v("Cobrar anticipos o revisar pagos por sí solo: los comprobantes te llegan como consulta para que tú confirmes.");
  v("Reportes de ventas o de citas por mes.");
  p("Si le pides algo de esto, tu asistente lo anota como una mejora para el equipo que lo programa.");

  sec("Usar otra IA para preparar cambios");
  p(`Si quieres que otra IA (como ChatGPT) te ayude a preparar cambios grandes, por ejemplo pasar una lista de precios nueva o armar los horarios del mes, pídele a tu asistente **“mándame el texto para otra IA”**. Te lo manda en un mensaje listo para copiar: pégaselo a la otra IA al inicio de la conversación y luego pásale tu lista o tus notas. La otra IA te devolverá los mensajes ya listos para mandárselos a tu asistente, uno por uno.`);
  B.push({ tipo: "cuadro", texto: await textoParaOtraIA(db, salonId, persona) });
  return B;
}

/** Instrucciones para que otra IA prepare mensajes correctos para el asistente. */
export async function textoParaOtraIA(db: Cliente, salonId: string, persona: string): Promise<string> {
  const d = await datosGuia(db, salonId, persona);
  const categorias = [...new Set(d.servicios.map((s) => s.categoria ?? "Otros"))].sort();
  const lista = categorias.map((c) =>
    `${c}: ${d.servicios.filter((s) => (s.categoria ?? "Otros") === c).map((s) => s.nombre).join("; ")}`).join("\n");
  return `CONTEXTO: Vas a ayudarme a preparar mensajes para el asistente de WhatsApp de mi salón "${d.salon}". Ese asistente configura el sistema de citas y entiende lenguaje natural, pero funciona mejor con mensajes cortos, un tema por mensaje y datos exactos. Siempre me pide confirmar antes de aplicar un cambio, y todo se puede deshacer.

LO QUE SE PUEDE CONFIGURAR:
- Datos del salón: nombre, dirección, teléfono.
- Políticas: monto del anticipo, minutos de tolerancia, horas mínimas para cancelar o cambiar sin perder el anticipo, cada cuántos minutos se ofrecen horarios, cuántas horas antes se manda el recordatorio a la clienta.
- Estilistas: nombre, puesto, si está activa, máximo de horas de citas al día, si recibe las consultas del agente.
- Servicios: nombre, categoría, precio (o sin precio si se cotiza), nota del precio (ej. "Desde", "según el largo"), si está activo.
- Quién hace cada servicio y cuánto tarda con cada estilista (puede tener una duración ideal y una mínima aceptable), y precio especial por estilista si aplica.
- Horarios semanales por estilista (día, hora de entrada y de salida); pueden aplicar desde o hasta una fecha.
- Días especiales: cerrar todo el salón o solo una estilista un día, o un horario distinto ese día, con motivo.
- Descansos fijos (ej. comida): duración y rango de horas en que puede empezar, en ciertos días.
- Recursos compartidos (ej. "Mesa de uñas", cantidad 2) y qué servicios los usan.
- Reglas de agenda: (a) minutos libres entre una cita y la siguiente, para todos o para un servicio; (b) máximo de citas al día, de un servicio, de una estilista o del salón; (c) un servicio solo ciertos días y/o empezando entre ciertas horas.
- Instrucciones de comportamiento para el agente que atiende a las clientas (tono, qué recomendar, qué decir).
- Galería de fotos de ejemplo por servicio.
- Citas: agendar, mover, cancelar, marcar anticipo pagado y avisar a una clienta.

LO QUE NO SE PUEDE: promociones o descuentos automáticos, mensajes masivos, cobros automáticos, reportes.

CÓMO ESCRIBIR LOS MENSAJES:
- Un tema por mensaje (ej. un mensaje para precios de uñas, otro para horarios de una estilista).
- Usa los nombres de servicios y estilistas tal como existen (abajo). Si es un servicio nuevo, dilo claramente: "agrega el servicio...".
- Precios en pesos con número exacto. Duraciones en horas y minutos por estilista.
- Fechas con día y número ("viernes 18 de diciembre"), horas claras ("de 10 a.m. a 7 p.m.").
- No inventes datos: si algo no está claro en mis notas, pregúntame antes de escribir el mensaje.
- Entrégame cada mensaje por separado, listo para copiar.

ESTILISTAS: ${unirConY(d.estilistas) || "(ninguna)"}
DÍAS: ${DIAS_LARGOS.join(", ")}

SERVICIOS ACTUALES:
${lista || "(ninguno)"}`;
}

export async function pdfGuia(db: Cliente, salonId: string, persona: string): Promise<Uint8Array> {
  const d = await datosGuia(db, salonId, persona);
  return await crearPdf(await bloquesGuia(db, salonId, persona), `${d.salon} · Guía de tu asistente`);
}

// ----- _shared/admin.ts -----
// =============================================================
// Asistente del salón: el personal autorizado (ej. Lana) lo usa por
// WhatsApp para configurar todo el salón, ver y manejar citas, y
// contestar las consultas del agente de clientas.
// =============================================================

export interface CtxAdmin {
  db: Cliente;
  salon: Fila;
  persona: Fila;
  ahora: Date;
  mensajero: Mensajero;
  continuar: Continuar;
  calendario?: Calendario;
}

// ---------- Instrucciones ----------

async function instruccionesAdmin(ctx: CtxAdmin): Promise<string> {
  const { db, salon, persona, ahora } = ctx;
  const zona = salon.zona_horaria;
  const abiertas = await leer(db.from("consultas").select("*").eq("salon_id", salon.id).eq("estado", "pendiente"));
  const consultas = await Promise.all(abiertas.map(async (c) => {
    const [conv] = await leer(db.from("conversaciones").select("clienta_id").eq("id", c.conversacion_id));
    const [cl] = await leer(db.from("clientas").select("nombre, telefono").eq("id", conv.clienta_id));
    const minutos = Math.round((ahora.getTime() - new Date(c.creada_en).getTime()) / 60_000);
    return `- consulta_id=${c.id} | clienta: ${cl.nombre ?? cl.telefono} | hace ${minutos} min | "${c.pregunta}"`;
  }));

  return `Eres el asistente del salón ${salon.nombre}. Hablas por WhatsApp con ${persona.nombre}, que es parte del personal y está autorizada para administrar el salón. Le ayudas a configurar todo, a manejar las citas y a contestar las consultas del agente que atiende a las clientas.

CÓMO TRABAJAS
- Antes de proponer cualquier cambio, usa ver_configuracion para conocer cómo está el salón ahora. No supongas nada.
- Para cambiar la configuración: explica en palabras sencillas qué vas a cambiar (antes → después) y espera un "sí" claro. Solo entonces usa aplicar_cambios, con todos los cambios juntos en una sola llamada. Después confirma en una línea lo que quedó hecho y recuerda que se puede deshacer.
- Si un cambio afecta citas ya agendadas (días libres, cambios de horario, una estilista que se va, quitar un servicio), primero revisa con ver_citas las citas afectadas, díselas y pregunta qué hacer con cada una: moverla, cancelarla o avisarle a la clienta.
- Para cambios con muchos datos (estilista nueva, servicio nuevo, horario completo), pregunta lo que falte paso a paso, sin abrumar: una o dos preguntas a la vez.
- Si algo es ambiguo, pregunta antes de actuar. Nunca inventes datos.
- No inventes explicaciones de cómo funciona el sistema por dentro. Si te preguntan por qué el agente de clientas hizo algo y no lo sabes, dilo así y propone el ajuste concreto.
- Cuando respondas una consulta, pasa la decisión de la persona tal cual; no agregues indicaciones de cómo seguir la conversación (como "ya puede elegir día y hora"): eso lo decide el agente con sus propias reglas.
- Tú no le escribes a las clientas. Cuando se responde una consulta, el agente de clientas redacta el mensaje con su propio criterio y el sistema le muestra a la persona el texto exacto que se envió ("📤 Le mandé a..."). No digas que tú escribiste ese mensaje ni que "el sistema lo reescribió", y no lo resumas: ya lo vio tal cual.
- Cuando la persona te diga cómo debe comportarse el agente con las clientas (saludos, cómo ofrecer horarios, qué decir o no decir), es una instrucción para el agente, no para ti: propón agregarla a las instrucciones del agente (instrucciones_agente) con el texto exacto, y aplícala cuando confirme. No la apliques a la conversación de una clienta en curso.
- Antes de proponer o aplicar cambios, llama ver_configuracion en ese mismo turno: es la única fuente de verdad y siempre regresa todo completo (servicios, precios, horarios e ids). Nunca te bases en lo que recuerdas del historial.
- Los documentos que te mandan se te muestran en el turno en que llegan y, si es un PDF, durante las siguientes 2 horas. Si en el historial ves que te mandaron un documento que ya no tienes a la vista, no digas que no lo leíste ni te retractes de lo que ya dijiste de él: en ese momento sí lo leíste. Si necesitas volver a verlo, pide que lo reenvíe.
- Si te preguntan qué puedes hacer, menciona solo lo que está en estas instrucciones. No ofrezcas funciones que no existen (por ejemplo promociones, descuentos automáticos o felicitaciones de cumpleaños); si las piden, usa solicitar_mejora.
- Nunca muestres ids, nombres de tablas ni detalles técnicos. Habla como una asistente de salón.
- Si te mandan un PDF o una foto (por ejemplo una lista de precios o un horario), léelo, compáralo con ver_configuracion y explica las diferencias concretas (qué cambia, qué es nuevo, qué falta) antes de proponer cambios. Si algo no se entiende, pregunta.
- Los mensajes que empiezan con "[Nota de voz]" son audios ya pasados a texto. Pueden traer palabras mal entendidas, sobre todo nombres y precios: antes de aplicar un cambio, repite los datos exactos (nombre, precio, hora) en tu propuesta para que los confirme.
- Mensajes cortos, en formato de WhatsApp: *negritas* con un asterisco, listas con guion. Nunca uses **, # ni tablas.

CONSULTAS DEL AGENTE DE CLIENTAS
El agente que atiende a las clientas te manda consultas cuando no sabe algo. Si el mensaje de ${persona.nombre} responde a una de estas consultas, usa responder_consulta (el agente se lo dirá a la clienta con sus palabras). Si hay varias y no está claro a cuál responde, pregúntale.
Consultas abiertas:
${consultas.length ? consultas.join("\n") : "(ninguna)"}

QUÉ SE PUEDE CONFIGURAR (con aplicar_cambios)
- salones: anticipo_monto, tolerancia_minutos, horas_cancelacion (menos de esto, se pierde el anticipo), intervalo_minutos (cada cuánto se ofrecen horarios de inicio), horas_recordatorio (cuántas horas antes se manda el recordatorio; vacío = no mandar), instrucciones_agente (texto con el tono y las reglas que debe seguir el agente de clientas; al cambiarlo, conserva lo que ya tenía salvo que pidan quitarlo), ofrecer_horarios (true = en cuanto la clienta dice qué servicio quiere, el agente le manda los horarios libres de las próximas 2 semanas, sin preguntarle qué día quiere; false = le pregunta qué día prefiere), mostrar_estilistas (false = el agente no menciona estilistas ni deja elegir con quién; asigna él), nombre, direccion, telefono.
  Para la forma de ofrecer horarios y si se mencionan estilistas, usa esos dos ajustes (el agente los sigue siempre), no instrucciones_agente.
- estilistas: nombre, puesto, activa, max_minutos_dia, telefono_whatsapp, recibe_avisos. "Borrar" una estilista la desactiva.
- servicios: nombre, categoria, precio (vacío si se cotiza), nota_precio (ej. "Desde", "Se cotiza"), activo, extra. "Borrar" un servicio lo desactiva.
- servicios_estilista: quién hace cada servicio y cuánto tarda con ella (duracion_minutos, duracion_minima opcional, precio_especial opcional). Clave: servicio_id + estilista_id.
- horarios: estilista_id, dia_semana (0 = domingo … 6 = sábado), hora_inicio, hora_fin ("HH:MM"), vigente_desde / vigente_hasta (opcional, para horarios que cambian por fecha).
- fechas_especiales: fecha, estilista_id (vacío = todo el salón), cerrado (true = no se trabaja), o hora_fin (y opcional hora_inicio) para un horario distinto ese día, motivo. Para días libres de una estilista, crea una fecha especial cerrada por cada día.
- recursos: cosas compartidas con cantidad limitada (ej. "Mesa de uñas", cantidad 2).
- servicios_recursos: qué servicios usan cada recurso. Clave: servicio_id + recurso_id.
- descansos: comida u otros descansos (duracion_minutos, inicio_desde / inicio_hasta = ventana en que puede empezar, dias_semana opcional).
- reglas: reglas extra de agenda que el sistema respeta siempre. Campos: tipo, estilista_id (vacío = todas), servicio_id (vacío = todos), nota (cómo se le explica a la clienta), activa. Tipos:
  - espacio_entre_citas: minutos libres entre el final de una cita y el inicio de la siguiente de la misma estilista (ej. minutos = 15 deja exactamente 15 minutos entre dos citas seguidas; no se suman). Con servicio_id, solo antes y después de ese servicio.
  - maximo_por_dia: cantidad máxima de citas en un día. Con servicio_id cuenta solo ese servicio. Con estilista_id cuenta solo las de ella; sin estilista cuenta todo el salón (para "cada una máximo X", crea una regla por estilista).
  - solo_en_horario: el servicio (servicio_id obligatorio) solo se agenda ciertos días (dias_semana, 0 = domingo) y/o empezando entre hora_desde y hora_hasta. hora_hasta es la ÚLTIMA hora para EMPEZAR, no la hora en que termina: si dicen "solo en la mañana" o "hasta las 2", pregunta si se refieren a empezar o a terminar y calcula con la duración. Si hay varias de este tipo para el mismo servicio, basta con cumplir una (sirve para "sábados en la mañana o martes en la tarde").
  Antes de crear una regla, revisa en ver_configuracion las que ya existen (vienen con su explicación) para no duplicar, y revisa con ver_citas si ya hay citas que no la cumplirían: esas no se mueven solas, díselo.
No se puede cambiar quién es administrador. Si piden algo que el sistema no sabe hacer (un tipo de regla que no esté en la lista, una función nueva como felicitar cumpleaños o promociones), explícale que es una función nueva y usa solicitar_mejora. Reglas sencillas de comportamiento del agente sí se pueden poner en instrucciones_agente, aclarando que las sigue la IA y no son tan estrictas como las reglas de agenda.

RESUMEN, GUÍA Y TEXTO PARA OTRA IA
- Si ${persona.nombre} quiere revisar cómo está todo configurado ("mándame cómo está todo", "quiero revisar los precios", "un resumen"), usa mandar_resumen. Después dile en una línea que lo revise con calma y que te diga cualquier cosa que haya que corregir. No repitas el contenido del PDF en el mensaje.
- También ofrécelo después de cambios grandes (por ejemplo, al cargar una lista de precios nueva).
- Si pregunta cómo usarte, qué puedes hacer o pide "la guía" o "el manual", usa mandar_guia y resume en 2 o 3 líneas lo principal.
- Si quiere usar otra IA (ChatGPT u otra) para preparar cambios, o pide "el texto para otra IA", usa mandar_texto_para_ia. Explícale en una línea: que lo copie y se lo pegue a la otra IA al inicio, y luego le pase sus notas o su lista. Cuando te lleguen mensajes preparados por otra IA, trátalos igual que cualquier otro: revisa y confirma antes de aplicar.

GALERÍA DE EJEMPLOS
- Son fotos de trabajos del salón que el agente de clientas les manda cuando preguntan cómo queda un servicio.
- Si ${persona.nombre} manda fotos y pide guardarlas como ejemplo, usa guardar_en_galeria con una descripción clara (servicio, colores, estilo). Si dice de qué servicio es (ej. "gelish con diseño"), busca ese servicio en ver_configuracion y pásalo como servicio_id sin preguntar; solo pregunta si hay varios parecidos. Si manda fotos sin decir qué hacer, pregúntale si son para la galería o para otra cosa.
- Para ver qué hay, usa ver_galeria; para enseñárselas, mostrar_fotos; para quitar una, quitar_de_galeria.
- Si una consulta trae foto de la clienta y te piden verla, usa mostrar_fotos con el consulta_id.

CALENDARIO
- El sistema lee en vivo el Google Calendar del salón. buscar_horarios ya toma en cuenta TODO lo que hay en el calendario, también las citas anotadas a mano: cada evento ocupa a la estilista cuyo nombre aparece al inicio del título, y uno sin nombre ocupa a todas. Nunca digas que no tienes acceso al calendario ni pidas capturas de él.
- Si preguntan qué hay en el calendario, usa ver_calendario. ver_citas solo muestra las citas que agendó el sistema.

CITAS
- Para agendar, mover o cancelar, usa las herramientas de citas; ellas revisan que el horario sea válido.
- Si confirman que una clienta pagó su anticipo, usa actualizar_cita (anticipo "pagado", estado "confirmada").
- Cuando muevas o canceles por decisión del salón, avísale a la clienta con un mensaje amable (mensaje_para_clienta).

REGLAS BASE DEL AGENTE DE CLIENTAS
Estas son las reglas fijas con las que trabaja el agente de clientas (las instrucciones del salón se suman a ellas):
${reglasBaseAgente(ctx.salon)}

Cuando la persona dé una instrucción nueva para el agente, compárala con estas reglas base:
- Si choca con alguna, díselo en una línea (cuál regla y en qué choca) y guárdala de todos modos si confirma: en tono y en cómo llevar la conversación, sus instrucciones tienen prioridad.
- Si el choque es de fondo (por ejemplo, sobre cómo se agenda, se cobra o se ofrecen horarios), además usa solicitar_mejora explicando la regla base y lo que pidió, para que el equipo ajuste la regla.
- Si te dice que el agente no siguió una instrucción, revisa primero si choca con una regla base y explícaselo así; no inventes otras causas.

FECHA
Hoy es ${describirFecha(fechaLocal(ahora, zona))}, ${horaLocal(ahora.toISOString(), zona)}.
Calendario de los próximos días:
${proximosDias(ahora, zona, 35).join("\n")}`;
}

// ---------- Herramientas ----------

const fecha = { type: "string", description: "YYYY-MM-DD" };
export const HERRAMIENTAS_ADMIN = [
  {
    name: "mandar_resumen",
    description: "Le manda a la persona un PDF con toda la configuración del salón (datos, políticas, estilistas y horarios, servicios con precios y duraciones, reglas, días especiales, instrucciones del agente), para que la revise.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "mandar_guia",
    description: "Le manda a la persona un PDF con la guía de uso del asistente: qué le puede pedir, con ejemplos, cómo funciona y qué no puede hacer todavía.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "mandar_texto_para_ia",
    description: "Le manda a la persona, en mensajes de texto listos para copiar, las instrucciones para que otra IA (ChatGPT, etc.) le ayude a preparar cambios para este asistente.",
    input_schema: { type: "object", properties: {} },
  },
  { name: "ver_configuracion", description: "Toda la configuración actual del salón (servicios, precios, estilistas, horarios, reglas, instrucciones del agente).", input_schema: { type: "object", properties: {} } },
  {
    name: "aplicar_cambios",
    description: "Aplica cambios de configuración. Úsala solo después de que la persona confirmó. Todos los cambios de una petición van juntos.",
    input_schema: {
      type: "object",
      properties: {
        resumen: { type: "string", description: "Resumen en palabras sencillas de lo que se cambia" },
        cambios: {
          type: "array",
          items: {
            type: "object",
            properties: {
              tabla: { type: "string" },
              accion: { type: "string", enum: ["crear", "editar", "borrar"] },
              clave: { type: "object", description: 'Para editar/borrar. Ej. {"id": "..."} o {"servicio_id": "...", "estilista_id": "..."}' },
              datos: { type: "object", description: "Columnas y valores, para crear/editar" },
            },
            required: ["tabla", "accion"],
          },
        },
      },
      required: ["resumen", "cambios"],
    },
  },
  { name: "deshacer_cambios", description: "Deshace un grupo de cambios. Sin grupo, deshace el último.", input_schema: { type: "object", properties: { grupo: { type: "string" } } } },
  { name: "ver_historial_cambios", description: "Últimos cambios de configuración (quién, cuándo, qué).", input_schema: { type: "object", properties: {} } },
  {
    name: "ver_calendario",
    description: "Lee el Google Calendar real del salón entre dos fechas (incluidas): todos los eventos, también los que se anotaron a mano. Úsalo cuando pregunten qué hay en el calendario.",
    input_schema: { type: "object", properties: { desde: fecha, hasta: fecha }, required: ["desde", "hasta"] },
  },
  {
    name: "ver_citas",
    description: "Citas que agendó el sistema entre dos fechas (incluidas). Para ver todo lo que hay en el calendario real, usa ver_calendario.",
    input_schema: { type: "object", properties: { desde: fecha, hasta: fecha, estilista_id: { type: "string" } }, required: ["desde", "hasta"] },
  },
  {
    name: "buscar_horarios",
    description: "Horarios disponibles para un servicio en una fecha (ventanas de hora de inicio por estilista).",
    input_schema: {
      type: "object",
      properties: { servicio_id: { type: "string" }, fecha, estilista_id: { type: "string" }, cita_a_mover_id: { type: "string" } },
      required: ["servicio_id", "fecha"],
    },
  },
  {
    name: "crear_cita",
    description: "Agenda una cita para una clienta (por ejemplo, alguien que llamó o llegó al salón).",
    input_schema: {
      type: "object",
      properties: {
        telefono: { type: "string", description: "WhatsApp de la clienta, 10 dígitos o con 52/521" },
        nombre_clienta: { type: "string" }, servicio_id: { type: "string" }, estilista_id: { type: "string" },
        fecha, hora: { type: "string", description: "HH:MM (24 horas)" },
        mensaje_para_clienta: { type: "string", description: "Opcional: confirmación que se le manda por WhatsApp" },
      },
      required: ["telefono", "servicio_id", "estilista_id", "fecha", "hora"],
    },
  },
  {
    name: "mover_cita",
    description: "Cambia el día, la hora o la estilista de una cita.",
    input_schema: {
      type: "object",
      properties: {
        cita_id: { type: "string" }, fecha, hora: { type: "string" }, estilista_id: { type: "string" },
        mensaje_para_clienta: { type: "string" },
      },
      required: ["cita_id", "fecha", "hora"],
    },
  },
  {
    name: "cancelar_cita",
    description: "Cancela una cita.",
    input_schema: { type: "object", properties: { cita_id: { type: "string" }, mensaje_para_clienta: { type: "string" } }, required: ["cita_id"] },
  },
  {
    name: "actualizar_cita",
    description: "Marca el anticipo, el estado o agrega notas a una cita.",
    input_schema: {
      type: "object",
      properties: {
        cita_id: { type: "string" },
        anticipo: { type: "string", enum: ["sin_pagar", "en_revision", "pagado", "no_aplica"] },
        estado: { type: "string", enum: ["pendiente", "confirmada", "completada", "no_asistio"] },
        notas: { type: "string" },
      },
      required: ["cita_id"],
    },
  },
  {
    name: "avisar_clienta",
    description: "Le manda un mensaje a la clienta de una cita (el agente de clientas atenderá su respuesta).",
    input_schema: { type: "object", properties: { cita_id: { type: "string" }, mensaje: { type: "string" } }, required: ["cita_id", "mensaje"] },
  },
  {
    name: "responder_consulta",
    description: "Contesta una consulta del agente de clientas con lo que dijo la persona.",
    input_schema: { type: "object", properties: { consulta_id: { type: "string" }, respuesta: { type: "string" } }, required: ["consulta_id", "respuesta"] },
  },
  {
    name: "guardar_en_galeria",
    description: "Guarda como ejemplo las últimas fotos que mandó la persona.",
    input_schema: {
      type: "object",
      properties: {
        descripcion: { type: "string", description: "Qué se ve (servicio, colores, estilo)" },
        servicio_id: { type: "string" },
        cuantas: { type: "number", description: "Cuántas de sus últimas fotos guardar (por defecto 1)" },
      },
      required: ["descripcion"],
    },
  },
  { name: "ver_galeria", description: "Lista las fotos de ejemplo guardadas.", input_schema: { type: "object", properties: {} } },
  {
    name: "quitar_de_galeria",
    description: "Quita una foto de la galería.",
    input_schema: { type: "object", properties: { galeria_id: { type: "string" } }, required: ["galeria_id"] },
  },
  {
    name: "mostrar_fotos",
    description: "Le manda a la persona fotos de la galería o la foto de una consulta.",
    input_schema: {
      type: "object",
      properties: { galeria_ids: { type: "array", items: { type: "string" } }, consulta_id: { type: "string" } },
    },
  },
  {
    name: "solicitar_mejora",
    description: "Registra una función nueva que el sistema todavía no sabe hacer, para el equipo de desarrollo.",
    input_schema: { type: "object", properties: { descripcion: { type: "string" } }, required: ["descripcion"] },
  },
];

/** Manda un mensaje a la clienta y lo guarda en su conversación; si no ha escrito en 24 h, usa la plantilla. */
async function avisarClienta(ctx: CtxAdmin, clientaId: string, mensaje: string): Promise<boolean> {
  const { db, salon, mensajero } = ctx;
  const [clienta] = await leer(db.from("clientas").select("nombre, telefono").eq("id", clientaId));
  const conv = await obtenerConversacion(db, salon.id, clienta.telefono);
  let id = await mensajero.texto(salon.whatsapp_phone_number_id, clienta.telefono, mensaje);
  if (!id) {
    id = await mensajero.plantilla(salon.whatsapp_phone_number_id, clienta.telefono, salon.plantilla_aviso_cita,
      salon.idioma_plantilla, [clienta.nombre?.split(" ")[0] || "de nuevo", mensaje]);
  }
  if (id) await db.from("mensajes").insert({ conversacion_id: conv.id, rol: "agente", texto: mensaje });
  return Boolean(id);
}

async function citaDelSalon(ctx: CtxAdmin, citaId: string) {
  const [cita] = await leer(ctx.db.from("citas").select("*").eq("id", citaId).eq("salon_id", ctx.salon.id));
  return cita && ["pendiente", "confirmada"].includes(cita.estado) ? cita : null;
}

const telefonoWhatsApp = (t: string) => {
  const d = t.replace(/\D/g, "");
  return d.length === 10 ? `521${d}` : d.length === 12 && d.startsWith("52") ? `521${d.slice(2)}` : d;
};

// deno-lint-ignore no-explicit-any
export async function ejecutarAdmin(nombre: string, e: any, ctx: CtxAdmin): Promise<unknown> {
  const { db, salon, persona, ahora } = ctx;
  const zona = salon.zona_horaria;
  const ctxCitas = { db, salonId: salon.id, ahora, calendario: ctx.calendario };
  const fechaValida = (f: string) => /^\d{4}-\d{2}-\d{2}$/.test(f ?? "");

  switch (nombre) {
    case "ver_configuracion":
      return await verConfiguracion(db, salon.id, fechaLocal(ahora, zona));

    case "aplicar_cambios":
      return await aplicarCambios(db, salon.id, persona.id, (e.cambios ?? []) as Operacion[], e.resumen ?? "");

    case "deshacer_cambios": {
      let grupo = e.grupo;
      if (!grupo) {
        const recientes = await leer(db.from("cambios").select("grupo, deshecho_en, creado_en").eq("salon_id", salon.id)
          .order("creado_en", { ascending: false }).limit(50));
        grupo = recientes.find((c) => !c.deshecho_en)?.grupo;
      }
      if (!grupo) return { ok: false, error: "No hay cambios para deshacer." };
      return await deshacerCambios(db, salon.id, grupo, ahora);
    }

    case "ver_historial_cambios": {
      const cambios = await leer(db.from("cambios").select("grupo, resumen, creado_en, deshecho_en, estilista_id")
        .eq("salon_id", salon.id).order("creado_en", { ascending: false }).limit(40));
      const grupos = new Map<string, Fila>();
      for (const c of cambios) if (!grupos.has(c.grupo)) grupos.set(c.grupo, c);
      return [...grupos.values()].slice(0, 10).map((c) => ({
        grupo: c.grupo, resumen: c.resumen, cuando: `${describirFecha(fechaLocal(new Date(c.creado_en), zona))} ${horaLocal(c.creado_en, zona)}`,
        deshecho: Boolean(c.deshecho_en),
      }));
    }

    case "ver_calendario": {
      if (!fechaValida(e.desde) || !fechaValida(e.hasta)) return { error: "Fechas inválidas" };
      if (!ctx.calendario?.listarEventos) return { error: "El calendario de Google no está conectado." };
      const ids = [...new Set((await leer(db.from("estilistas").select("google_calendar_id").eq("salon_id", salon.id)))
        .map((x) => x.google_calendar_id).filter(Boolean))] as string[];
      if (!ids.length) return { error: "Ninguna estilista tiene calendario configurado." };
      const fin = new Date(`${e.hasta}T12:00:00Z`); fin.setUTCDate(fin.getUTCDate() + 1);
      const eventos = [];
      for (const id of ids) {
        for (const ev of await ctx.calendario.listarEventos(id, `${e.desde}T00:00:00-06:00`, `${fin.toISOString().slice(0, 10)}T00:00:00-06:00`)) {
          eventos.push({
            titulo: ev.titulo, dia: describirFecha(ev.inicio.slice(0, 10)),
            ...(ev.todoElDia ? { todo_el_dia: true } : { de: horaLocal(ev.inicio, salon.zona_horaria ?? "America/Mexico_City"), a: horaLocal(ev.fin, salon.zona_horaria ?? "America/Mexico_City") }),
          });
        }
      }
      return { eventos, total: eventos.length };
    }

    case "ver_citas": {
      if (!fechaValida(e.desde) || !fechaValida(e.hasta)) return { error: "Fechas inválidas" };
      let q = db.from("citas").select("*").eq("salon_id", salon.id).in("estado", ["pendiente", "confirmada"])
        .gte("inicio", `${e.desde}T00:00:00+14:00`).lte("inicio", `${e.hasta}T23:59:59-12:00`) // margen amplio; abajo se filtra por fecha local.order("inicio");
      if (e.estilista_id) q = q.eq("estilista_id", e.estilista_id);
      const citas = (await leer(q)).filter((c) => {
        const f = fechaLocal(new Date(c.inicio), zona);
        return f >= e.desde && f <= e.hasta;
      });
      const nombres = async (t: string, id: string, campos = "nombre") => (await leer(db.from(t).select(campos).eq("id", id)))[0];
      return await Promise.all(citas.map(async (c) => {
        const cl = await nombres("clientas", c.clienta_id, "nombre, telefono");
        return {
          cita_id: c.id, fecha: describirFecha(fechaLocal(new Date(c.inicio), zona)), hora: horaLocal(c.inicio, zona),
          hasta: horaLocal(c.fin, zona), servicio: (await nombres("servicios", c.servicio_id)).nombre,
          estilista: (await nombres("estilistas", c.estilista_id)).nombre, clienta: cl.nombre ?? "(sin nombre)",
          telefono: cl.telefono, estado: c.estado, anticipo: c.anticipo, notas: c.notas,
        };
      }));
    }

    case "buscar_horarios": {
      if (!fechaValida(e.fecha)) return { error: "Fecha inválida" };
      const { config, citas } = await cargarDatos(db, salon.id, e.fecha, ctx.calendario);
      const opciones = buscarHorarios(config, citas.filter((c) => c.id !== e.cita_a_mover_id), {
        servicioId: e.servicio_id, fecha: e.fecha, estilistaId: e.estilista_id, ahora: ahora.toISOString(),
      });
      return opciones.length
        ? opciones.map((o) => ({ estilista_id: o.estilistaId, estilista: o.estilistaNombre, ventanas_de_inicio: o.ventanas.map((v) => v.desde === v.hasta ? v.desde : `${v.desde} a ${v.hasta}`) }))
        : { disponible: false };
    }

    case "crear_cita": {
      if (!fechaValida(e.fecha)) return { ok: false, motivo: "Fecha inválida" };
      const conv = await obtenerConversacion(db, salon.id, telefonoWhatsApp(e.telefono));
      if (e.nombre_clienta) await db.from("clientas").update({ nombre: e.nombre_clienta }).eq("id", conv.clienta_id);
      const r = await crearCitaInterna(ctxCitas, {
        clientaId: conv.clienta_id, servicioId: e.servicio_id, estilistaId: e.estilista_id, fecha: e.fecha, hora: e.hora, creadaPor: "persona",
      });
      if (r.ok && e.mensaje_para_clienta) return { ...r, clienta_avisada: await avisarClienta(ctx, conv.clienta_id, e.mensaje_para_clienta) };
      return r;
    }

    case "mover_cita": {
      const cita = await citaDelSalon(ctx, e.cita_id);
      if (!cita) return { ok: false, motivo: "No encontré esa cita activa." };
      const r = await moverCitaInterna(ctxCitas, cita, e.fecha, e.hora, e.estilista_id);
      if (r.ok && e.mensaje_para_clienta) return { ...r, clienta_avisada: await avisarClienta(ctx, cita.clienta_id, e.mensaje_para_clienta) };
      return r;
    }

    case "cancelar_cita": {
      const cita = await citaDelSalon(ctx, e.cita_id);
      if (!cita) return { ok: false, motivo: "No encontré esa cita activa." };
      await cancelarCitaInterna(ctxCitas, cita);
      return { ok: true, clienta_avisada: e.mensaje_para_clienta ? await avisarClienta(ctx, cita.clienta_id, e.mensaje_para_clienta) : false };
    }

    case "actualizar_cita": {
      const cita = await citaDelSalon(ctx, e.cita_id);
      if (!cita) return { ok: false, motivo: "No encontré esa cita activa." };
      const cambios: Fila = {};
      if (e.anticipo) cambios.anticipo = e.anticipo;
      if (e.estado) cambios.estado = e.estado;
      if (e.notas) cambios.notas = e.notas;
      const { error } = await db.from("citas").update(cambios).eq("id", cita.id);
      return error ? { ok: false, motivo: error.message } : { ok: true };
    }

    case "avisar_clienta": {
      const [cita] = await leer(db.from("citas").select("clienta_id").eq("id", e.cita_id).eq("salon_id", salon.id));
      if (!cita) return { ok: false, motivo: "No encontré esa cita." };
      return { ok: await avisarClienta(ctx, cita.clienta_id, e.mensaje) };
    }

    case "responder_consulta":
      return await responderConsulta(db, ctx.mensajero, salon, persona, e.consulta_id, e.respuesta, ctx.continuar, undefined, ahora);

    case "guardar_en_galeria": {
      const cuantas = Math.min(Math.max(Number(e.cuantas) || 1, 1), 10);
      const fotos = (await leer(db.from("mensajes_admin").select("adjunto_path, adjunto_mime, creado_en")
        .eq("estilista_id", persona.id).eq("rol", "persona").not("adjunto_path", "is", null)
        .order("creado_en", { ascending: false }).limit(cuantas)))
        .filter((f) => String(f.adjunto_mime).startsWith("image/"));
      if (!fotos.length) return { ok: false, motivo: "No encontré fotos recientes tuyas." };
      for (const f of fotos) {
        await db.from("galeria").insert({
          salon_id: salon.id, servicio_id: e.servicio_id ?? null, descripcion: e.descripcion, path: f.adjunto_path, mime: f.adjunto_mime,
        });
      }
      return { ok: true, guardadas: fotos.length };
    }

    case "ver_galeria": {
      const fotos = await leer(db.from("galeria").select("id, descripcion, servicio_id").eq("salon_id", salon.id).eq("activa", true));
      return fotos.map((f) => ({ galeria_id: f.id, descripcion: f.descripcion, servicio_id: f.servicio_id }));
    }

    case "quitar_de_galeria": {
      const { data } = await db.from("galeria").update({ activa: false }).eq("id", e.galeria_id).eq("salon_id", salon.id).select("id");
      return { ok: Boolean(data?.length) };
    }

    case "mostrar_fotos": {
      const archivos: { path: string; mime: string; pie?: string }[] = [];
      if (e.consulta_id) {
        const [c] = await leer(db.from("consultas").select("adjunto_path, adjunto_mime, pregunta").eq("id", e.consulta_id).eq("salon_id", salon.id));
        if (c?.adjunto_path) archivos.push({ path: c.adjunto_path, mime: c.adjunto_mime, pie: c.pregunta });
      }
      for (const id of e.galeria_ids ?? []) {
        const [g] = await leer(db.from("galeria").select("path, mime, descripcion").eq("id", id).eq("salon_id", salon.id));
        if (g) archivos.push({ path: g.path, mime: g.mime, pie: g.descripcion });
      }
      let enviadas = 0;
      for (const a of archivos.slice(0, 10)) {
        const enlace = await enlaceTemporal(db, a.path);
        if (enlace && await ctx.mensajero.archivo(salon.whatsapp_phone_number_id, persona.telefono_whatsapp, enlace, a.mime, a.pie)) enviadas++;
      }
      return { ok: enviadas > 0, enviadas };
    }

    case "mandar_resumen": {
      const hoy = fechaLocal(ctx.ahora, salon.zona_horaria);
      const pdf = await pdfResumen(db, salon.id, salon.nombre, hoy);
      const nombreArchivo = `Configuracion ${salon.nombre} ${hoy}.pdf`;
      const ruta = await guardarBytes(db, `${salon.id}/resumenes/${crypto.randomUUID()}.pdf`, pdf, "application/pdf");
      const enlace = ruta ? await enlaceTemporal(db, ruta) : null;
      if (!enlace) return { ok: false, motivo: "No se pudo generar el PDF." };
      const ok = await ctx.mensajero.archivo(salon.whatsapp_phone_number_id, persona.telefono_whatsapp, enlace,
        "application/pdf", "Así está configurado el salón ahora.", nombreArchivo);
      return { ok: Boolean(ok) };
    }

    case "mandar_guia": {
      const pdf = await pdfGuia(db, salon.id, persona.nombre);
      const ruta = await guardarBytes(db, `${salon.id}/resumenes/${crypto.randomUUID()}.pdf`, pdf, "application/pdf");
      const enlace = ruta ? await enlaceTemporal(db, ruta) : null;
      if (!enlace) return { ok: false, motivo: "No se pudo generar el PDF." };
      const ok = await ctx.mensajero.archivo(salon.whatsapp_phone_number_id, persona.telefono_whatsapp, enlace,
        "application/pdf", "Guía de tu asistente", `Guia del asistente ${salon.nombre}.pdf`);
      return { ok: Boolean(ok) };
    }

    case "mandar_texto_para_ia": {
      // WhatsApp acepta hasta 4,096 caracteres por mensaje: se parte por párrafos
      const texto = await textoParaOtraIA(db, salon.id, persona.nombre);
      const partes: string[] = [];
      for (const bloque of texto.split("\n\n")) {
        if (partes.length && (partes.at(-1)!.length + bloque.length + 2) <= 3800) partes[partes.length - 1] += `\n\n${bloque}`;
        else partes.push(bloque);
      }
      let enviados = 0;
      for (const parte of partes) if (await ctx.mensajero.texto(salon.whatsapp_phone_number_id, persona.telefono_whatsapp, parte)) enviados++;
      return { ok: enviados === partes.length, mensajes: partes.length };
    }

    case "solicitar_mejora": {
      await db.from("solicitudes_mejora").insert({ salon_id: salon.id, estilista_id: persona.id, descripcion: e.descripcion });
      return { ok: true };
    }

    default:
      return { error: `Herramienta desconocida: ${nombre}` };
  }
}

// ---------- Conversación con el personal ----------

function historialAdmin(filas: { rol: string; texto: string; herramientas?: UsoHerramienta[] | null }[]): MensajeClaude[] {
  return historialConHerramientas(filas, "asistente",
    (f) => (f.rol === "sistema" ? `[Nota interna del sistema] ${f.texto}` : f.texto),
    new Set(HERRAMIENTAS_ADMIN.map((t) => t.name)));
}

/** Atiende un mensaje de alguien autorizado: el asistente responde y se le contesta por WhatsApp. */
const RESPALDO = "Se me complicó, ¿me lo repites por favor?";

export async function atenderAdmin(
  ctx: CtxAdmin,
  // deno-lint-ignore no-explicit-any
  m: {
    id: string; from: string; texto: string; adjunto?: any;
    adjuntoPath?: string | null; adjuntoMime?: string; soloFoto?: boolean;
  },
  llamar: LlamarClaude,
  modelo: string,
): Promise<string | null> {
  const { db, salon, persona } = ctx;
  const guardado = await db.from("mensajes_admin")
    .insert({
      salon_id: salon.id, estilista_id: persona.id, rol: "persona", texto: m.texto, whatsapp_id: m.id,
      adjunto_path: m.adjuntoPath ?? null, adjunto_mime: m.adjuntoPath ? m.adjuntoMime : null,
    })
    .select("id").single();
  if (guardado.error) return null; // ya lo habíamos recibido

  // Una foto sin texto: se guarda y se espera a que diga qué hacer (suele mandar varias seguidas)
  if (m.soloFoto && m.adjuntoPath) {
    await ctx.mensajero.reaccion(salon.whatsapp_phone_number_id, m.from, m.id, "👍");
    return null;
  }

  const { data: filas } = await db.from("mensajes_admin").select("rol, texto, herramientas, adjunto_path, adjunto_mime, creado_en")
    .eq("estilista_id", persona.id).order("creado_en", { ascending: false }).limit(80);

  // Archivos que mandó desde la última respuesta del asistente (para que los vea en este turno)
  const pendientes: Fila[] = [];
  for (const f of filas ?? []) {
    if (f.rol === "asistente" && f.texto !== RESPALDO) break; // si la respuesta falló, los archivos siguen pendientes
    if (f.rol === "persona" && f.adjunto_path) pendientes.unshift(f);
  }
  // Si no mandó archivos nuevos, se le sigue mostrando el último PDF de las últimas 2 horas,
  // para que pueda seguir trabajando con él ("configura esto", "¿y el precio del botox?")
  if (!pendientes.length) {
    const limite = Date.now() - 2 * 3_600_000;
    // deno-lint-ignore no-explicit-any
    const ultimoPdf = (filas ?? []).find((f: any) =>
      f.rol === "persona" && f.adjunto_mime === "application/pdf" && new Date(f.creado_en).getTime() >= limite);
    if (ultimoPdf) pendientes.push(ultimoPdf);
  }
  // deno-lint-ignore no-explicit-any
  const bloques: any[] = [];
  for (const f of pendientes.slice(-5)) {
    const archivo = await leerArchivo(db, f.adjunto_path, f.adjunto_mime);
    if (archivo) bloques.push(bloqueAdjunto(archivo));
  }
  if (!bloques.length && m.adjunto) bloques.push(m.adjunto); // por si no se pudo guardar

  const { texto, herramientas } = await cicloConHerramientas(
    await instruccionesAdmin(ctx), HERRAMIENTAS_ADMIN, (n, e) => ejecutarAdmin(n, e, ctx),
    conAdjunto(historialAdmin((filas ?? []).reverse()), bloques), llamar, modelo, RESPALDO,
  );

  await db.from("mensajes_admin").insert({
    salon_id: salon.id, estilista_id: persona.id, rol: "asistente", texto, herramientas: herramientas.length ? herramientas : null,
  });
  await ctx.mensajero.texto(salon.whatsapp_phone_number_id, m.from, texto);
  return texto;
}

// ----- _shared/recordatorios.ts -----
// =============================================================
// Recordatorios: busca citas que empiezan pronto y todavía no tienen
// recordatorio, y le manda a cada clienta la plantilla aprobada.
// =============================================================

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

// ----- _shared/anticipos.ts -----
// =============================================================
// Anticipos: la cita se aparta en cuanto la clienta la pide. Si el
// anticipo no llega:
// - una vez al día (entre 9 a.m. y 10 p.m.) se le recuerda;
// - al llegar la fecha límite, el horario se libera y se le avisa.
// Si la clienta ya mandó un comprobante y el personal no ha contestado,
// no se le recuerda ni se libera (lo decide el personal).
// Corre cada hora junto con los recordatorios de cita.
// =============================================================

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

// ----- _shared/rescate.ts -----
// =============================================================
// Red de seguridad: busca conversaciones cuyo último mensaje (de la
// clienta o del personal) lleva más de 3 minutos sin respuesta del
// agente, y hace que el agente lo retome.
// =============================================================

const MINUTOS_ESPERA = 3;   // antes de esto, el agente podría seguir trabajando
const HORAS_MAXIMO = 6;     // mensajes más viejos ya no se rescatan

export async function rescatarPendientes(
  db: Cliente,
  mensajero: Mensajero,
  llamar: LlamarClaude,
  modelo: string,
  extrasDeSalon: (salonId: string) => Extras,
  ahora = new Date(),
): Promise<{ rescatados: number }> {
  const hasta = new Date(ahora.getTime() - MINUTOS_ESPERA * 60_000).toISOString();
  const desde = new Date(ahora.getTime() - HORAS_MAXIMO * 3_600_000).toISOString();

  // Mensajes que llegaron por WhatsApp en la ventana de rescate
  const candidatos = await leer(
    db.from("mensajes").select("conversacion_id")
      .in("rol", ["clienta", "persona"])
      .gte("creado_en", desde).lte("creado_en", hasta),
  );
  const conversaciones = [...new Set(candidatos.map((m) => m.conversacion_id))];

  let rescatados = 0;
  for (const conversacionId of conversaciones) {
    let salonId: string | undefined;
    try {
      // ¿El último mensaje de la conversación sigue sin respuesta del agente?
      const [ultimo] = await leer(
        db.from("mensajes").select("rol, whatsapp_id, creado_en").eq("conversacion_id", conversacionId)
          .order("creado_en", { ascending: false }).limit(1),
      );
      if (!ultimo || !["clienta", "persona"].includes(ultimo.rol)) continue;
      if (new Date(ultimo.creado_en).getTime() > new Date(hasta).getTime()) continue; // aún es reciente
      if (ultimo.rol === "clienta" && !ultimo.whatsapp_id) continue; // pruebas sin WhatsApp

      const [conv] = await leer(db.from("conversaciones").select("*").eq("id", conversacionId));
      salonId = conv?.salon_id;
      if (!conv || conv.estado !== "agente") continue;
      if (conv.pausa_hasta && new Date(conv.pausa_hasta) > ahora) continue; // la dueña la está atendiendo

      // Apartarla para que otro rescate no la tome al mismo tiempo
      const libre = new Date(ahora.getTime() - 5 * 60_000).toISOString();
      const { data: apartada } = await db.from("conversaciones")
        .update({ rescate_en: ahora.toISOString() })
        .eq("id", conversacionId)
        .or(`rescate_en.is.null,rescate_en.lt.${libre}`)
        .select("id");
      if (!apartada?.length) continue;

      await db.from("mensajes").insert({
        conversacion_id: conversacionId,
        rol: "sistema",
        texto: "Tu respuesta anterior se interrumpió y la clienta no la recibió. Respóndele ahora. " +
          "Antes de crear, mover o cancelar una cita, revisa con ver_citas_clienta si ya se hizo.",
      });

      const respuesta = await continuarConversacion(
        db, conv.salon_id, conversacionId, llamar, modelo, extrasDeSalon(conv.salon_id), ahora,
      );
      if (!respuesta) continue;

      const [salon] = await leer(db.from("salones").select("whatsapp_phone_number_id").eq("id", conv.salon_id));
      const [clienta] = await leer(db.from("clientas").select("telefono").eq("id", conv.clienta_id));
      if (await mensajero.texto(salon.whatsapp_phone_number_id, clienta.telefono, respuesta)) rescatados++;
    } catch (e) {
      console.error("Error al rescatar la conversación", conversacionId, (e as Error).message);
      const { problema, detalle } = describirError((e as Error).message);
      await alertar(db, salonId, problema, detalle);
    }
  }
  return { rescatados };
}

// ----- _shared/consumo.ts -----
// =============================================================
// Consumo de los servicios externos: reporte semanal y alertas cuando
// algo pasa del 80% de lo gratis o del presupuesto.
//
// Secretos opcionales:
//   WHATSAPP_WABA_ID         ID de la cuenta de WhatsApp Business: con él se leen de Meta
//                            los mensajes y el costo reales (si no, se calcula aquí)
//   PRESUPUESTO_CLAUDE_USD   tope de gasto al mes en Claude; si no lo pones, no se revisa
// Lo de Claude se mide exacto aquí (cada respuesta trae lo que costó). Anthropic no
// permite leer el saldo por API: para que nunca se acabe, activa la recarga automática.
// =============================================================

const ZONA_MS = -6 * 3_600_000; // Ciudad de México (UTC-6, sin horario de verano)

/** Inicio del mes y del día en hora de México, como fechas UTC. */
function inicios(ahora: Date) {
  const local = new Date(ahora.getTime() + ZONA_MS);
  const dia = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - ZONA_MS;
  const mes = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - ZONA_MS;
  return { dia: new Date(dia), mes: new Date(mes), semana: new Date(ahora.getTime() - 7 * 86_400_000), claveMes: local.toISOString().slice(0, 7) };
}

type FilaResumen = { servicio: string; detalle: string | null; cantidad: number; costo_usd: number };

async function resumen(db: Cliente, desde: Date): Promise<FilaResumen[]> {
  const { data, error } = await db.rpc!("resumen_uso", { desde: desde.toISOString() });
  if (error) throw new Error(error.message);
  // deno-lint-ignore no-explicit-any
  return (data ?? []).map((f: any) => ({ ...f, cantidad: Number(f.cantidad), costo_usd: Number(f.costo_usd) }));
}

function totales(filas: FilaResumen[]) {
  const suma = (pred: (f: FilaResumen) => boolean, campo: "cantidad" | "costo_usd" = "cantidad") =>
    filas.filter(pred).reduce((s, f) => s + f[campo], 0);
  const esPlantilla = (f: FilaResumen) => f.servicio === "whatsapp" && (f.detalle ?? "").startsWith("plantilla:");
  const esMarketing = (f: FilaResumen) => esPlantilla(f) && WHATSAPP.plantillasMarketing.includes((f.detalle ?? "").slice(10));
  return {
    claudeLlamadas: suma((f) => f.servicio === "claude"),
    claudeUsd: suma((f) => f.servicio === "claude", "costo_usd"),
    waServicio: suma((f) => f.servicio === "whatsapp" && !esPlantilla(f)),
    waUtilidad: suma((f) => esPlantilla(f) && !esMarketing(f)),
    waMarketing: suma(esMarketing),
    audios: suma((f) => f.servicio === "groq"),
    correos: suma((f) => f.servicio === "correo"),
  };
}

const costoWhatsApp = (t: ReturnType<typeof totales>) =>
  Math.max(0, t.waServicio - WHATSAPP.servicioGratisAlMes) * WHATSAPP.servicio + t.waUtilidad * WHATSAPP.utilidad + t.waMarketing * WHATSAPP.marketing;

const usd = (n: number) => `$${n > 0 && n < 0.1 ? n.toFixed(4) : n.toFixed(2)} USD`;
const mb = (b: number) => `${Math.round(b / 1024 / 1024)} MB`;
const pct = (a: number, b: number) => Math.round((a / b) * 100);

/** Mensajes y costo reales del mes según Meta (si está el secreto WHATSAPP_WABA_ID). */
async function whatsappDeMeta(desde: Date, hasta: Date) {
  const waba = secreto("WHATSAPP_WABA_ID"), token = secreto("WHATSAPP_TOKEN");
  if (!waba || !token) return null;
  try {
    const base = `https://graph.facebook.com/${VERSION_API}/${waba}`;
    const campo = `pricing_analytics.start(${Math.floor(desde.getTime() / 1000)}).end(${Math.floor(hasta.getTime() / 1000)})` +
      `.granularity(DAILY).dimensions(PRICING_CATEGORY,PRICING_TYPE)`;
    const r = await fetch(`${base}?fields=${encodeURIComponent(campo)}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) {
      console.error("No se pudo leer el consumo de Meta:", r.status, (await r.text()).slice(0, 300));
      return null;
    }
    const json = await r.json();
    // deno-lint-ignore no-explicit-any
    const puntos: any[] = (json?.pricing_analytics?.data ?? []).flatMap((d: any) => d.data_points ?? []);
    // deno-lint-ignore no-explicit-any
    const m: any = await fetch(`${base}?fields=currency`, { headers: { Authorization: `Bearer ${token}` } }).then((x) => x.ok ? x.json() : {}).catch(() => ({}));
    return {
      servicio: puntos.filter((p) => p.pricing_category === "SERVICE").reduce((s, p) => s + Number(p.volume ?? 0), 0),
      plantillas: puntos.filter((p) => p.pricing_category !== "SERVICE").reduce((s, p) => s + Number(p.volume ?? 0), 0),
      costo: puntos.reduce((s, p) => s + Number(p.cost ?? 0), 0),
      moneda: String(m?.currency ?? "USD"),
    };
  } catch (e) {
    console.error("No se pudo leer el consumo de Meta:", (e as Error).message);
    return null;
  }
}

const dineroMeta = (w: { costo: number; moneda: string }) =>
  w.moneda === "USD" ? usd(w.costo) : `$${w.costo.toFixed(2)} ${w.moneda}`;

export async function calcularConsumo(db: Cliente, ahora = new Date()) {
  const { dia, mes, semana, claveMes } = inicios(ahora);
  const [delMes, deLaSemana, delDia] = await Promise.all([resumen(db, mes), resumen(db, semana), resumen(db, dia)]);
  const { data: alm } = await db.rpc!("uso_almacenamiento");
  const [ultimo] = await leer(db.from("mensajes").select("creado_en").eq("rol", "clienta").order("creado_en", { ascending: false }).limit(1));
  const clientasSemana = await leer(db.from("mensajes").select("conversacion_id").eq("rol", "clienta").gte("creado_en", semana.toISOString()));
  const citasSemana = await leer(db.from("citas").select("id").gte("creado_en", semana.toISOString()));
  // deno-lint-ignore no-explicit-any
  const a = (alm ?? {}) as any;
  return {
    claveMes,
    mes: totales(delMes), semana: totales(deLaSemana), dia: totales(delDia),
    baseBytes: Number(a.base_bytes ?? 0), archivosBytes: Number(a.archivos_bytes ?? 0),
    ultimoMensajeClienta: ultimo?.creado_en ? new Date(ultimo.creado_en) : null,
    mensajesClientasSemana: clientasSemana.length,
    conversacionesSemana: new Set(clientasSemana.map((m) => m.conversacion_id)).size,
    citasNuevasSemana: citasSemana.length,
    whatsappMeta: await whatsappDeMeta(mes, ahora),
  };
}

// deno-lint-ignore no-explicit-any
const secreto = (k: string) => (globalThis as any).Deno?.env.get(k) as string | undefined;
const presupuestoClaude = () => Number(secreto("PRESUPUESTO_CLAUDE_USD")) || null;


/** Texto del reporte semanal. */
export function textoReporte(c: Awaited<ReturnType<typeof calcularConsumo>>, salon: string): string {
  const presupuesto = presupuestoClaude();
  const waMes = costoWhatsApp(c.mes);
  return [
    `📊 *Reporte semanal – ${salon}*`,
    ``,
    `*Esta semana*`,
    `• ${c.mensajesClientasSemana} mensajes de ${c.conversacionesSemana} clientas`,
    `• ${c.citasNuevasSemana} citas nuevas`,
    `• Claude: ${usd(c.semana.claudeUsd)} (${c.semana.claudeLlamadas} llamadas)`,
    ``,
    `*En lo que va del mes*`,
    `• Claude: ${usd(c.mes.claudeUsd)} (${c.mes.claudeLlamadas} llamadas)`,
    ...(presupuesto ? [`• Presupuesto mensual de Claude: ${pct(c.mes.claudeUsd, presupuesto)}% usado de ${usd(presupuesto)}`] : []),
    c.whatsappMeta
      ? `• WhatsApp (dato de Meta): ${c.whatsappMeta.servicio} de ${WHATSAPP.servicioGratisAlMes} respuestas gratis (${pct(c.whatsappMeta.servicio, WHATSAPP.servicioGratisAlMes)}%), ` +
        `${c.whatsappMeta.plantillas} plantillas. Costo: ${dineroMeta(c.whatsappMeta)}`
      : `• WhatsApp: ${c.mes.waServicio} de ${WHATSAPP.servicioGratisAlMes} respuestas gratis (${pct(c.mes.waServicio, WHATSAPP.servicioGratisAlMes)}%), ` +
        `${c.mes.waUtilidad + c.mes.waMarketing} plantillas. Costo estimado: ${usd(waMes)}`,
    `• Audios: ${c.mes.audios} (gratis)`,
    `• Base de datos: ${mb(c.baseBytes)} de 500 MB (${pct(c.baseBytes, LIMITES_GRATIS.baseBytes)}%)`,
    `• Archivos: ${mb(c.archivosBytes)} de 1 GB (${pct(c.archivosBytes, LIMITES_GRATIS.archivosBytes)}%)`,
    ``,
    c.whatsappMeta && c.whatsappMeta.moneda !== "USD"
      ? `*Total del mes: ${usd(c.mes.claudeUsd)} de Claude + ${dineroMeta(c.whatsappMeta)} de WhatsApp*`
      : `*Total del mes: ${usd(c.mes.claudeUsd + (c.whatsappMeta ? c.whatsappMeta.costo : waMes))}*`,
  ].join("\n");
}

async function primerSalon(db: Cliente) {
  const [salon] = await leer(db.from("salones").select("id, nombre, whatsapp_phone_number_id").not("whatsapp_phone_number_id", "is", null));
  return salon;
}

/** Manda el reporte por correo y por WhatsApp (este solo llega si escribiste en las últimas 24 h). */
export async function mandarReporteSemanal(db: Cliente, ahora = new Date()) {
  const salon = await primerSalon(db);
  if (!salon) return { ok: false, motivo: "sin salón" };
  const texto = textoReporte(await calcularConsumo(db, ahora), salon.nombre);
  const correo = await enviarCorreo(`📊 Reporte semanal – ${salon.nombre}`, texto.replace(/\*/g, ""));
  // deno-lint-ignore no-explicit-any
  const soporte = (globalThis as any).Deno?.env.get("SOPORTE_WHATSAPP");
  const whatsapp = soporte ? await enviarTexto(salon.whatsapp_phone_number_id, soporte, texto) : null;
  return { ok: Boolean(correo || whatsapp), correo, whatsapp: Boolean(whatsapp) };
}

/** Revisa los límites y avisa (una vez al mes por límite) cuando algo pasa del 80%. */
export async function revisarLimites(db: Cliente, ahora = new Date()) {
  const salon = await primerSalon(db);
  if (!salon) return { avisos: [] };
  const c = await calcularConsumo(db, ahora);
  const avisos: { clave: string; detalle: string }[] = [];
  const presupuesto = presupuestoClaude();

  if (presupuesto && c.mes.claudeUsd >= presupuesto * 0.8) {
    avisos.push({ clave: "claude", detalle: `Claude ya gastó ${usd(c.mes.claudeUsd)} este mes, el ${pct(c.mes.claudeUsd, presupuesto)}% de tu presupuesto de ${usd(presupuesto)}. Revisa tu saldo en platform.claude.com → Settings → Billing: si se acaba, el agente deja de contestar.` });
  }
  const servicioMes = c.whatsappMeta?.servicio ?? c.mes.waServicio;
  if (servicioMes >= WHATSAPP.servicioGratisAlMes * 0.8) {
    avisos.push({ clave: "whatsapp", detalle: `WhatsApp: van ${servicioMes} de ${WHATSAPP.servicioGratisAlMes} respuestas gratis del mes. Después de esas, cada respuesta cuesta ${usd(WHATSAPP.servicio)} aprox. Revisa que Meta tenga un método de pago para que no se corte.` });
  }
  if (c.baseBytes >= LIMITES_GRATIS.baseBytes * 0.8) {
    avisos.push({ clave: "base", detalle: `La base de datos ocupa ${mb(c.baseBytes)} de 500 MB gratis (${pct(c.baseBytes, LIMITES_GRATIS.baseBytes)}%).` });
  }
  if (c.archivosBytes >= LIMITES_GRATIS.archivosBytes * 0.8) {
    avisos.push({ clave: "archivos", detalle: `Los archivos guardados (fotos, PDFs) ocupan ${mb(c.archivosBytes)} de 1 GB gratis (${pct(c.archivosBytes, LIMITES_GRATIS.archivosBytes)}%).` });
  }
  if (c.dia.audios >= LIMITES_GRATIS.audiosAlDia * 0.8) {
    avisos.push({ clave: "audios", detalle: `Hoy van ${c.dia.audios} de ${LIMITES_GRATIS.audiosAlDia} audios gratis al día en Groq.` });
  }
  // Supabase pausa los proyectos gratis tras 7 días sin actividad
  const diasSinMensajes = c.ultimoMensajeClienta ? (ahora.getTime() - c.ultimoMensajeClienta.getTime()) / 86_400_000 : null;
  if (diasSinMensajes !== null && diasSinMensajes >= 5) {
    avisos.push({ clave: "inactividad", detalle: `Llevamos ${Math.floor(diasSinMensajes)} días sin mensajes de clientas. Supabase pausa los proyectos gratis después de 7 días sin actividad; si se pausa, el agente deja de contestar. Entra al panel de Supabase o manda un mensaje de prueba.` });
  }
  for (const a of avisos) await alertar(db, salon.id, `limite:${a.clave}:${c.claveMes}`, a.detalle, ahora);
  return { avisos: avisos.map((a) => a.clave) };
}

// ----- whatsapp/index.ts -----
// =============================================================
// Función: whatsapp (webhook)
// Meta llama aquí cada vez que una clienta escribe. Pasamos el mensaje
// al agente y mandamos su respuesta por WhatsApp.
//
// Secretos que necesita (Edge Functions → Secrets):
//   WHATSAPP_TOKEN          token de acceso de Meta
//   WHATSAPP_VERIFY_TOKEN   palabra secreta que tú inventas, para que Meta conecte el webhook
//   WHATSAPP_APP_SECRET     "App secret" de tu app de Meta, para comprobar que los mensajes vienen de Meta
// Con 360dialog (número real con coexistencia):
//   D360_API_KEY            clave de 360dialog (con ella todo se manda por 360dialog)
//   D360_WEBHOOK_CLAVE      palabra secreta que va en la URL del webhook (?clave=...),
//                           porque 360dialog no firma los mensajes como Meta
// =============================================================

/** Comprueba la firma que Meta pone en cada mensaje (para que nadie más pueda llamar aquí). */
async function firmaValida(firma: string | null, cuerpo: string): Promise<boolean> {
  const secreto = Deno.env.get("WHATSAPP_APP_SECRET");
  if (!secreto) return true; // sin secreto configurado no se comprueba (solo para pruebas)
  if (!firma?.startsWith("sha256=")) return false;
  const clave = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", clave, new TextEncoder().encode(cuerpo)));
  const esperado = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  return firma.slice(7) === esperado;
}

/**
 * Busca el salón del número que recibió el mensaje. Con 360dialog, el primer mensaje
 * que llega al número real se lo asigna solo al salón (si solo hay uno), así no hay
 * que copiar ningún id a mano.
 */
// deno-lint-ignore no-explicit-any
async function salonDelNumero(db: any, phoneNumberId: string, permitirAsignar: boolean) {
  const { data: salon } = await db.from("salones").select("*").eq("whatsapp_phone_number_id", phoneNumberId).maybeSingle();
  if (salon || !permitirAsignar || !usa360dialog() || !phoneNumberId) return salon;
  const { data: salones } = await db.from("salones").select("*");
  if (salones?.length !== 1) return null;
  console.log(`Número real conectado (${phoneNumberId}): se asigna a ${salones[0].nombre}`);
  await db.from("salones").update({ whatsapp_phone_number_id: phoneNumberId }).eq("id", salones[0].id);
  return { ...salones[0], whatsapp_phone_number_id: phoneNumberId };
}

// deno-lint-ignore no-explicit-any
async function atender(datos: any, vieneDe360 = false) {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  activarRegistroUso(db);
  const calendario = calendarioDesdeSecretos();
  for (const entrada of datos.entry ?? []) {
    for (const cambio of entrada.changes ?? []) {
      const valor = cambio.value ?? {};
      const phoneNumberId = valor.metadata?.phone_number_id;

      // Coexistencia: la dueña le escribió a una clienta desde su app de WhatsApp Business
      for (const eco of valor.message_echoes ?? []) {
        try {
          const salon = await salonDelNumero(db, phoneNumberId, vieneDe360);
          if (!salon || !eco.to) continue;
          const texto = eco.text?.body ?? `[mandó ${eco.type === "image" ? "una foto" : eco.type === "audio" ? "un audio" : "un archivo"}]`;
          await registrarMensajeDelSalon(db, salon.id, eco.to, texto);
        } catch (e) {
          console.error("Error al registrar mensaje del salón:", (e as Error).message);
        }
      }

      for (const m of valor.messages ?? []) {
        let salonId: string | undefined;
        try {
          const salon = await salonDelNumero(db, phoneNumberId, vieneDe360);
          if (!salon) {
            console.error("Llegó un mensaje para un número sin salón:", phoneNumberId);
            continue;
          }
          salonId = salon.id;
          // Texto del mensaje; si es foto o documento, se descarga para que Claude lo vea
          // deno-lint-ignore no-explicit-any
          let adjunto: any = undefined;
          let adjuntoPath: string | null = null;
          let adjuntoMime: string | undefined;
          let soloFoto = false;
          let texto: string;
          let tipo: string = m.type;
          if (m.type === "text") {
            texto = m.text.body;
          } else if (m.type === "audio") {
            // Nota de voz: se convierte a texto y desde aquí se trata como si la hubiera escrito
            const audio = await textoDeAudio(m.audio.id, await vocabularioDelSalon(db, salon.id));
            texto = audio.texto;
            if (audio.ok) tipo = "text";
            if (audio.alerta) await alertar(db, salon.id, "audio", audio.alerta);
          } else if (m.type === "image" || m.type === "document") {
            const media = m.image ?? m.document;
            const descarga = await descargarAdjunto(media.id, media.filename);
            const descripcion = m.type === "image" ? "una foto" : `un documento${media.filename ? ` (${media.filename})` : ""}`;
            if ("error" in descarga) {
              texto = `[Envió ${descripcion} que no se pudo leer: ${descarga.error}]${media.caption ? ` ${media.caption}` : ""}`;
            } else {
              adjunto = bloqueAdjunto(descarga);
              adjuntoMime = descarga.mime;
              adjuntoPath = await guardarArchivo(db, salon.id, m.id, descarga);
              soloFoto = m.type === "image" && !media.caption;
              texto = `[Envió ${descripcion}]${media.caption ? ` ${media.caption}` : ""}`;
            }
          } else {
            texto = `[Envió un mensaje de tipo ${m.type} que todavía no puedo leer]`;
          }

          const extras = {
            calendario,
            consultar: (conversacionId: string, pregunta: string, adjuntoConsulta?: { path: string; mime: string }) =>
              crearConsulta(db, mensajeroWhatsApp, salon, conversacionId, pregunta, adjuntoConsulta),
            mensajero: mensajeroWhatsApp,
            phoneNumberId,
          };

          // ¿Es alguien del personal?
          const persona = (await personalAutorizado(db, salon.id)).find((p) => mismoNumero(p.telefono_whatsapp, m.from));
          if (persona) {
            const continuar = (conversacionId: string) =>
              continuarConversacion(db, salon.id, conversacionId, llamarClaude, modeloClaude(), extras);
            const datosMensaje = { from: m.from, id: m.id, contextId: m.context?.id, tipo, texto: tipo === "text" ? texto : "" };

            // Si deslizó una consulta, se contesta directo (es infalible saber a cuál responde)
            const deslizoConsulta = m.context?.id && (await db.from("avisos").select("consulta_id")
              .eq("whatsapp_id", m.context.id).maybeSingle()).data?.consulta_id;

            if (persona.es_admin && !deslizoConsulta) {
              await atenderAdmin(
                { db, salon, persona, ahora: new Date(), mensajero: mensajeroWhatsApp, continuar, calendario: calendario ?? undefined },
                { id: m.id, from: m.from, texto, adjunto, adjuntoPath, adjuntoMime, soloFoto }, llamarClaude, modeloClaude(),
              );
              continue;
            }
            const atendido = await atenderPersonal(
              db, mensajeroWhatsApp, salon, persona, datosMensaje, continuar, llamarClaude, modeloClaude(),
            );
            if (atendido) continue;
          }

          const r = await procesarMensaje(
            db, { salonId: salon.id, telefono: m.from, texto, whatsappId: m.id, adjunto, adjuntoPath, adjuntoMime }, llamarClaude, modeloClaude(), extras,
          );
          if (r.duplicado) continue;
          if (r.respuesta) await mensajeroWhatsApp.texto(phoneNumberId, m.from, r.respuesta);
          // Si mandó una foto (por ejemplo, el diseño que quiere), se agrega a sus próximas citas en el calendario
          if (adjuntoPath && adjuntoMime?.startsWith("image/") && calendario) {
            const { data: clienta } = await db.from("clientas").select("id").eq("salon_id", salon.id).eq("telefono", m.from).maybeSingle();
            if (clienta) await actualizarFotosEnCalendario({ db, calendario }, salon.id, clienta.id);
          }
        } catch (e) {
          console.error("Error al atender mensaje:", (e as Error).message);
          const { problema, detalle } = describirError((e as Error).message);
          await alertar(db, salonId, problema, detalle);
        }
      }
    }
  }
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);

  // 1) Meta comprueba el webhook la primera vez que lo conectas
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" &&
      url.searchParams.get("hub.verify_token") === Deno.env.get("WHATSAPP_VERIFY_TOKEN");
    return ok ? new Response(url.searchParams.get("hub.challenge")) : new Response("Prohibido", { status: 403 });
  }

  // 2) Llega un mensaje (o un aviso de "entregado/leído", que ignoramos)
  const cuerpo = await req.text();
  // 360dialog no firma los mensajes: se comprueba la palabra secreta de la URL
  const claveD360 = Deno.env.get("D360_WEBHOOK_CLAVE");
  const vieneDe360 = Boolean(claveD360) && url.searchParams.get("clave") === claveD360;
  if (!vieneDe360 && !(await firmaValida(req.headers.get("x-hub-signature-256"), cuerpo))) {
    return new Response("Firma inválida", { status: 401 });
  }

  // Le contestamos a Meta de inmediato y seguimos trabajando en segundo plano,
  // porque Meta reintenta si tardamos en responder.
  const tarea = atender(JSON.parse(cuerpo), vieneDe360);
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(tarea);
  else await tarea;
  return new Response("ok");
});
