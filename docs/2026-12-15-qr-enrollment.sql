-- Ejecutar en Supabase SQL Editor antes de habilitar Administración > Alta nuevo socio QR.
-- No crea socios ni pagos hasta que un administrador aprueba una solicitud.
begin;

create table if not exists public.qr_enrollment_settings (
  gym_id text primary key,
  enabled boolean not null default false,
  transfer_instructions text not null default '',
  plan_ids text[] not null default '{}'
);

create table if not exists public.qr_enrollments (
  id uuid primary key,
  gym_id text not null references public.qr_enrollment_settings(gym_id),
  name text not null,
  cedula text not null,
  email text not null,
  phone text not null,
  referral_source text not null default '',
  plan_id text not null,
  plan_name text not null,
  price numeric not null check (price >= 0),
  duration integer not null check (duration > 0),
  duration_type text not null check (duration_type in ('days', 'months', 'years')),
  method text not null check (method in ('Efectivo', 'Transferencia', 'Tarjeta de Débito', 'Tarjeta de Crédito')),
  card_brand text,
  card_installments integer check (card_installments between 1 and 24),
  receipt_path text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  consent_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid,
  review_note text,
  member_id text,
  payment_id text
);
create unique index if not exists qr_enrollments_pending_document
  on public.qr_enrollments(gym_id, cedula) where status = 'pending';
create index if not exists qr_enrollments_gym_created on public.qr_enrollments(gym_id, created_at desc);

alter table public.qr_enrollment_settings enable row level security;
alter table public.qr_enrollments enable row level security;
revoke all on public.qr_enrollment_settings, public.qr_enrollments from anon, authenticated;
grant all on public.qr_enrollment_settings, public.qr_enrollments to service_role;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('member-enrollment-receipts', 'member-enrollment-receipts', false, 4194304,
  array['image/jpeg','image/png','image/webp','application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Mantener privados los comprobantes incluso si hay políticas generales de otros módulos.
drop policy if exists qr_enrollment_receipts_server_only on storage.objects;
create policy qr_enrollment_receipts_server_only on storage.objects as restrictive
  for all to anon, authenticated
  using (bucket_id <> 'member-enrollment-receipts')
  with check (bucket_id <> 'member-enrollment-receipts');

-- Solo el servidor autorizado puede invocar estas funciones.
-- El bloqueo por gimnasio serializa envíos y aprobaciones para evitar duplicados.
create or replace function public.submit_qr_enrollment(p_data jsonb)
returns uuid language plpgsql security invoker set search_path = public as $$
declare
  v_gym text := p_data->>'gym_id';
  v_id uuid := (p_data->>'id')::uuid;
  v_doc text := p_data->>'cedula';
  v_plan public.plans%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('qr-enrollment:' || v_gym, 0));
  if exists (select 1 from qr_enrollments where id = v_id and gym_id = v_gym and cedula = v_doc) then
    return v_id;
  end if;
  select p.* into v_plan from plans p join qr_enrollment_settings s on s.gym_id = p.gym_id::text
    join gyms g on g.id::text = s.gym_id
    where s.gym_id = v_gym and s.enabled and g.subscription in ('active','trial')
    and p.id::text = p_data->>'plan_id' and p.id::text = any(s.plan_ids) and p.is_active;
  if not found then raise exception 'El plan ya no está disponible.'; end if;
  if exists (select 1 from members where gym_id::text = v_gym
    and upper(regexp_replace(coalesce(cedula, ''), '[^a-zA-Z0-9]', '', 'g')) = v_doc)
    or exists (select 1 from qr_enrollments where gym_id = v_gym and cedula = v_doc and status = 'pending') then
    raise exception 'No pudimos completar el envío. Consultá en recepción si ya tenés una inscripción.';
  end if;
  if (select count(*) from qr_enrollments where gym_id = v_gym and created_at > now() - interval '1 hour') >= 100
    or (select count(*) from qr_enrollments where gym_id = v_gym and cedula = v_doc and created_at > now() - interval '1 day') >= 5 then
    raise exception 'Se alcanzó el límite de solicitudes. Intentá más tarde o consultá en recepción.';
  end if;
  insert into qr_enrollments(id, gym_id, name, cedula, email, phone, referral_source, plan_id,
    plan_name, price, duration, duration_type, method, card_brand, card_installments, receipt_path)
  values(v_id, v_gym, p_data->>'name', v_doc, p_data->>'email', p_data->>'phone',
    coalesce(p_data->>'referral_source',''), v_plan.id::text, v_plan.name, v_plan.price,
    v_plan.duration, v_plan.duration_type, p_data->>'method', p_data->>'card_brand',
    (p_data->>'card_installments')::integer, p_data->>'receipt_path');
  return v_id;
end $$;

create or replace function public.review_qr_enrollment(
  p_gym_id text, p_id uuid, p_reviewer uuid, p_action text,
  p_start date, p_payment_date date, p_note text default ''
) returns jsonb language plpgsql security invoker set search_path = public as $$
declare
  r public.qr_enrollments%rowtype;
  p public.plans%rowtype;
  v_member text;
  v_payment text;
  v_end date;
begin
  perform pg_advisory_xact_lock(hashtextextended('qr-enrollment:' || p_gym_id, 0));
  if not exists(select 1 from gyms where id::text = p_gym_id and user_id = p_reviewer
    and subscription in ('active','trial')) then raise exception 'Sin permisos.'; end if;
  select * into r from qr_enrollments where id = p_id and gym_id = p_gym_id for update;
  if not found then raise exception 'Solicitud no encontrada.'; end if;
  if r.status <> 'pending' then
    return jsonb_build_object('status', r.status, 'member_id', r.member_id);
  end if;
  if p_action = 'reject' then
    update qr_enrollments set status = 'rejected', reviewed_at = now(), reviewed_by = p_reviewer,
      review_note = p_note where id = p_id;
    return jsonb_build_object('status', 'rejected');
  end if;
  if p_action <> 'approve' or p_start is null or p_payment_date is null then
    raise exception 'Revisá las fechas y la acción.';
  end if;
  if exists (select 1 from members where gym_id::text = p_gym_id
    and upper(regexp_replace(coalesce(cedula, ''), '[^a-zA-Z0-9]', '', 'g')) = r.cedula) then
    raise exception 'Ya existe un socio con esta cédula. Revisá la solicitud antes de continuar.';
  end if;
  select * into p from plans where id::text = r.plan_id and gym_id::text = p_gym_id and is_active;
  if not found then raise exception 'El plan fue eliminado o deshabilitado. Revisá la solicitud.'; end if;
  v_end := (p_start + case r.duration_type
    when 'days' then make_interval(days => r.duration)
    when 'months' then make_interval(months => r.duration)
    when 'years' then make_interval(years => r.duration) end)::date;
  v_member := p_gym_id || '_member_qr_' || r.id::text;
  v_payment := p_gym_id || '_payment_qr_' || r.id::text;
  insert into members(id, gym_id, name, email, phone, cedula, referral_source, join_date,
    plan, plan_price, last_payment, next_payment, next_installment_due, status, balance_due)
  values(v_member, p.gym_id, r.name, r.email, r.phone, r.cedula, nullif(r.referral_source,''), p_payment_date,
    r.plan_name, r.price, p_start, v_end, v_end,
    case when v_end >= (now() at time zone 'America/Montevideo')::date then 'active'
      when v_end >= (now() at time zone 'America/Montevideo')::date - 30 then 'expired' else 'inactive' end, 0);
  insert into payments(id, gym_id, member_id, member_name, amount, date, start_date,
    plan, method, card_brand, card_installments, type, description, plan_id)
  values(v_payment, p.gym_id, v_member, r.name, r.price, p_payment_date, p_start,
    r.plan_name, r.method, r.card_brand, r.card_installments, 'plan',
    'Alta por QR aprobada. Pago de plan ' || r.plan_name, p.id);
  update qr_enrollments set status = 'approved', reviewed_at = now(), reviewed_by = p_reviewer,
    review_note = p_note, member_id = v_member, payment_id = v_payment where id = p_id;
  return jsonb_build_object('status', 'approved', 'member_id', v_member);
end $$;

revoke all on function public.submit_qr_enrollment(jsonb) from public, anon, authenticated;
revoke all on function public.review_qr_enrollment(text, uuid, uuid, text, date, date, text) from public, anon, authenticated;
grant execute on function public.submit_qr_enrollment(jsonb) to service_role;
grant execute on function public.review_qr_enrollment(text, uuid, uuid, text, date, date, text) to service_role;
commit;
