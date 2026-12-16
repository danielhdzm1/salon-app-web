-- =============================================================
-- Migración 0021: anticipos con fecha límite y reglas con vigencia
-- - La cita se aparta en cuanto la clienta da servicio, día, hora y
--   nombre. Si falta el anticipo, se le recuerda una vez al día y,
--   si llega la fecha límite sin pago, el horario se libera solo.
-- - Las reglas pueden valer solo entre dos fechas (ej. capacitación).
-- =============================================================
alter table salones add column if not exists dias_limite_anticipo int;   -- ej. 3: el anticipo se paga 3 días antes
alter table citas
  add column if not exists anticipo_limite       timestamptz,   -- si no ha pagado para entonces, se libera
  add column if not exists anticipo_recordado_en timestamptz;   -- último recordatorio del anticipo

alter table reglas
  add column if not exists vigente_desde date,   -- vacío = desde siempre
  add column if not exists vigente_hasta date;   -- vacío = sin fecha de fin

update salones set dias_limite_anticipo = 3 where anticipo_monto is not null and dias_limite_anticipo is null;
