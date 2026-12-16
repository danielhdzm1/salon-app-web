// =============================================================
// Cambios de configuración del salón, con registro para deshacer.
// El asistente solo puede tocar las tablas y columnas de esta lista,
// y solo registros que pertenezcan a su salón.
// =============================================================
import { describirRegla } from "./agenda.ts";
import { reglaDeFila } from "./cargar.ts";
import { type Cliente, type Fila, leer } from "./db.ts";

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
