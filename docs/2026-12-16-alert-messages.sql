-- Ejecutar en el SQL Editor de Supabase antes de usar Mensajes por alertas.
create table if not exists public.gym_alert_templates (
  gym_id text not null,
  alert_id text not null check (alert_id in ('expiring','contacted','expired','installment','installment_soon','follow_up','long_plan','complement','inactive')),
  message text not null check (char_length(btrim(message)) between 1 and 2000),
  updated_at timestamptz not null default now(),
  primary key (gym_id, alert_id)
);
alter table public.gym_alert_templates enable row level security;
revoke all on public.gym_alert_templates from public, anon, authenticated;
grant select, insert, update, delete on public.gym_alert_templates to service_role;
-- Acceso únicamente mediante /api/admin/alert-messages, que verifica dueño y club.
