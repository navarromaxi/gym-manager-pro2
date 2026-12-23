-- ManagerPro (proyecto gym-manager-pro2). Requiere 003. Reejecutable.
-- Permiso del asistente virtual para dar de alta socios con plan y pago. Apagado por defecto; se enciende aca solo para Club Victoria (demo_gym).
alter table public.gym_ai_assistant add column if not exists allow_members boolean not null default false;
update public.gym_ai_assistant set allow_members = true, updated_at = now() where gym_id = 'demo_gym';
select gym_id, enabled, allow_classes, allow_leads, allow_members from public.gym_ai_assistant;
