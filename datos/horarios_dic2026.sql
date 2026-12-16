-- Nuevos horarios del salón (diciembre 2026). Correr DESPUÉS de la migración 0021.
begin;

-- Mia ya no trabaja en el salón
update estilistas set activa = false where nombre ilike 'Mia%';

-- Nadie tiene horario de comida
delete from descansos;

-- Se quitan las reglas viejas de Lana (ej. "solo pestañas mientras Naomi está")
update reglas set activa = false
where estilista_id = (select id from estilistas where nombre = 'Lana');

-- Naomi: martes a sábado, primera cita 8:00 a.m., la última termina a más tardar 3:30 p.m.
delete from horarios where estilista_id = (select id from estilistas where nombre ilike 'Naomi%');
insert into horarios (estilista_id, dia_semana, hora_inicio, hora_fin)
select e.id, d, '08:00', '15:30' from estilistas e, unnest(array[2,3,4,5,6]) d where e.nombre ilike 'Naomi%';

-- Lana, capacitación (15 dic – 3 ene): lunes, miércoles, jueves y viernes, una sola cita a la 1:00 p.m.
delete from horarios where estilista_id = (select id from estilistas where nombre = 'Lana');
insert into horarios (estilista_id, dia_semana, hora_inicio, hora_fin, vigente_desde, vigente_hasta)
select e.id, d, '13:00', '15:30', '2026-12-15', '2027-01-03'
from estilistas e, unnest(array[1,3,4,5]) d where e.nombre = 'Lana';
insert into reglas (salon_id, tipo, estilista_id, servicio_id, hora_desde, hora_hasta, vigente_desde, vigente_hasta)
select e.salon_id, 'solo_en_horario', e.id, se.servicio_id, '13:00', '13:00', '2026-12-15', '2027-01-03'
from estilistas e join servicios_estilista se on se.estilista_id = e.id where e.nombre = 'Lana';

-- Lana desde el 4 de enero: lunes, miércoles, jueves y viernes de 1:30 p.m. a 9:00 p.m.
insert into horarios (estilista_id, dia_semana, hora_inicio, hora_fin, vigente_desde)
select e.id, d, '13:30', '21:00', '2027-01-04'
from estilistas e, unnest(array[1,3,4,5]) d where e.nombre = 'Lana';

commit;
