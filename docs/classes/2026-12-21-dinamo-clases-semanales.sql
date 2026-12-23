-- Carga los horarios semanales de Dinamo Fitness Club en Clases. Todas duran 60 minutos.
-- Ejecutar una sola vez en Supabase SQL Editor del sistema del gimnasio. Si se corre de nuevo no duplica nada.
-- Cupo 50 en todas (sin limite real); se ajusta despues desde la pantalla Clases.
-- weekday: 1=lunes ... 6=sabado.
do $$
declare gym text;
begin
  select id into gym from public.gyms where id = 'dinamo_gym';
  if gym is null then raise exception 'No encontre el gimnasio dinamo_gym. Revisar el id en la tabla gyms.'; end if;

  insert into public.class_templates (gym_id, title, weekday, start_time, duration_minutes, capacity)
  select gym, s.title, s.weekday, make_time(s.hour, 0, 0), 60, 50
  from (
    -- Funcional y Cross Training: lun a vie 7,8,9,10 y 16 a 20; sabado 9 y 10
    select 'Funcional y Cross Training' as title, d as weekday, h as hour from generate_series(1,5) d, unnest(array[7,8,9,10,16,17,18,19,20]) h
    union all select 'Funcional y Cross Training', 6, h from unnest(array[9,10]) h
    -- Sala y personalizados: lun a vie 7 a 13 y 15 a 21 (ultima clase empieza 12 y 20); sabado 9 a 11
    union all select 'Sala y personalizados', d, h from generate_series(1,5) d, unnest(array[7,8,9,10,11,12,15,16,17,18,19,20]) h
    union all select 'Sala y personalizados', 6, h from unnest(array[9,10]) h
    -- Running: lunes, miercoles y viernes 19
    union all select 'Running', d, 19 from unnest(array[1,3,5]) d
    -- Pilates: lunes, miercoles y sabado 11
    union all select 'Pilates', d, 11 from unnest(array[1,3,6]) d
  ) s
  where not exists (
    select 1 from public.class_templates t
    where t.gym_id = gym and t.title = s.title and t.weekday = s.weekday and t.start_time = make_time(s.hour, 0, 0)
  );

  perform public.generate_upcoming_class_occurrences();
end $$;

-- Control: cantidad de clases semanales por actividad (esperado: Funcional 47, Sala y personalizados 62, Running 3, Pilates 3).
select title, count(*) as clases_por_semana from public.class_templates where gym_id = 'dinamo_gym' group by title order by title;
