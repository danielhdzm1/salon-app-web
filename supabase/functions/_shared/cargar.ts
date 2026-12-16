// =============================================================
// Lee de la base de datos todo lo que necesita el motor de agenda
// para un salón y una fecha.
// =============================================================
import type { Cita, ConfigSalon, Regla } from "./agenda.ts";
import { type Cliente, type Fila, leer } from "./db.ts";
import type { Calendario, EventoCalendario } from "./calendario.ts";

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
