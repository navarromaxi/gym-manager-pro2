-- ManagerPro (proyecto gym-manager-pro2). Reejecutable.
-- Asistente virtual interno: configuracion por gimnasio. Solo se accede desde el servidor (service role), nunca desde el navegador.
-- Queda ENCENDIDO unicamente para Club Victoria (demo_gym). Los demas gimnasios lo activan desde Administracion > Asistente virtual.
create table if not exists public.gym_ai_assistant (
  gym_id text primary key references public.gyms(id) on delete cascade,
  enabled boolean not null default false,
  allow_classes boolean not null default true,
  allow_leads boolean not null default true,
  instructions text not null default '' check (length(instructions) <= 2000),
  updated_at timestamptz not null default now()
);
alter table public.gym_ai_assistant enable row level security;
revoke all on public.gym_ai_assistant from public, anon, authenticated;
grant all on public.gym_ai_assistant to service_role;

insert into public.gym_ai_assistant (gym_id, enabled) values ('demo_gym', true)
on conflict (gym_id) do update set enabled = true, updated_at = now();

select gym_id, enabled, allow_classes, allow_leads from public.gym_ai_assistant;
