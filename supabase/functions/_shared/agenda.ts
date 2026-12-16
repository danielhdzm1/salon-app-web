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
