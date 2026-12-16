-- Ejecutar en el SQL Editor de Supabase. Se puede ejecutar más de una vez.
-- Guarda el vencimiento por el que ya se contactó al socio. Si renueva por cualquier vía
-- cambia next_payment y vuelve solo a "sin contactar".
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'members' and column_name = 'expiring_contacted_for'
  ) then
    alter table public.members add column expiring_contacted_for date;
    -- Solo al crear la columna: conserva como contactados a los que ya lo estaban.
    update public.members set expiring_contacted_for = next_payment::text::date
      where expiring_soon_contacted is true and next_payment is not null and next_payment::text <> '';
  end if;
end $$;
notify pgrst, 'reload schema';
