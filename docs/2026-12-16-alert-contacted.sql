-- Ejecutar en el SQL Editor de Supabase. Se puede ejecutar más de una vez.
-- Guardan el período por el que ya se contactó al socio. Al renovar cambia la fecha
-- y la alerta vuelve a aparecer sola.
alter table public.members add column if not exists long_plan_followed_up_for date;
alter table public.custom_plans add column if not exists contacted_end_date date;
notify pgrst, 'reload schema';
