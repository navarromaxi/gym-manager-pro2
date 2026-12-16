-- Aplicar después de 2026-12-15-qr-enrollment.sql. No modifica pagos existentes.
begin;
create table if not exists public.qr_payment_settings (
  gym_id text primary key, enabled boolean not null default false,
  transfer_instructions text not null default '', plan_ids text[] not null default '{}'
);
create table if not exists public.qr_payment_requests (
  id uuid primary key, gym_id text not null references public.qr_payment_settings(gym_id),
  member_id text not null, member_name text not null, cedula text not null,
  kind text not null check (kind in ('new_plan','balance')),
  plan_id text, plan_name text, plan_price numeric(12,2) not null check (plan_price >= 0),
  duration integer, duration_type text,
  previous_plan text, previous_end date, balance_before numeric(12,2) not null check (balance_before >= 0),
  account_fingerprint text not null,
  amount numeric(12,2) not null check (amount > 0 and amount <= 10000000),
  remaining_balance numeric(12,2) generated always as (balance_before + plan_price - amount) stored,
  method text not null check (method in ('Efectivo','Transferencia','Tarjeta de Débito','Tarjeta de Crédito')),
  card_brand text, card_installments integer check (card_installments between 1 and 24), receipt_path text,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(), reviewed_at timestamptz, reviewed_by uuid, review_note text,
  start_date date, payment_date date, next_due date, payment_ids text[] not null default '{}',
  check (remaining_balance >= 0),
  check (kind <> 'new_plan' or (plan_id is not null and duration > 0 and duration_type in ('days','months','years')))
);
create unique index if not exists qr_payment_one_pending on public.qr_payment_requests(gym_id, member_id) where status='pending';
create index if not exists qr_payment_requests_gym_date on public.qr_payment_requests(gym_id, created_at desc);
create table if not exists public.qr_payment_lookup_limits (
  gym_id text not null, client_hash text not null, window_id bigint not null, attempts integer not null,
  primary key (gym_id, client_hash, window_id)
);
create index if not exists qr_payment_lookup_window on public.qr_payment_lookup_limits(window_id);
alter table public.qr_payment_settings enable row level security;
alter table public.qr_payment_requests enable row level security;
alter table public.qr_payment_lookup_limits enable row level security;
revoke all on public.qr_payment_settings, public.qr_payment_requests, public.qr_payment_lookup_limits from anon, authenticated;
grant all on public.qr_payment_settings, public.qr_payment_requests, public.qr_payment_lookup_limits to service_role;

create or replace function public.qr_payment_fingerprint(p_gym text, p_member text)
returns text language sql stable security invoker set search_path=public as $$
  select md5(jsonb_build_object('balance', coalesce(m.balance_due,0), 'plan',m.plan,
    'price',m.plan_price,'end',m.next_payment,'last',m.last_payment,'due',m.next_installment_due,
    'payments',(select md5(coalesce(string_agg(p.id::text || ':' || p.amount::text || ':' || p.date::text || ':' || coalesce(p.start_date::text,''), '|' order by p.id),''))
      from payments p where p.gym_id::text=p_gym and p.member_id::text=p_member))::text)
  from members m where m.gym_id::text=p_gym and m.id::text=p_member;
$$;

create or replace function public.lookup_qr_payment_member(p_gym text, p_document text, p_client_hash text)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare
  m public.members%rowtype;
  v_window bigint := floor(extract(epoch from now())/900)::bigint;
  v_attempts integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('qr-payment:' || p_gym,0));
  if not exists(select 1 from qr_payment_settings s join gyms g on g.id::text=s.gym_id
    where s.gym_id=p_gym and s.enabled and g.subscription in ('active','trial')) then
    return jsonb_build_object('error','Los pagos QR no están habilitados. Consultá en recepción.');
  end if;
  delete from qr_payment_lookup_limits where window_id < v_window-96;
  insert into qr_payment_lookup_limits values(p_gym,p_client_hash,v_window,1)
    on conflict (gym_id,client_hash,window_id) do update set attempts=qr_payment_lookup_limits.attempts+1
    returning attempts into v_attempts;
  if v_attempts > 30 or (select sum(attempts) from qr_payment_lookup_limits where gym_id=p_gym and window_id=v_window)>500 then
    return jsonb_build_object('error','Se alcanzó el límite de consultas. Intentá más tarde o consultá en recepción.','limited',true);
  end if;
  if (select count(*) from members where gym_id::text=p_gym and upper(regexp_replace(coalesce(cedula,''),'[^a-zA-Z0-9]','','g'))=p_document) <> 1 then
    return jsonb_build_object('error','No pudimos identificar tu ficha. Revisá la cédula o consultá en recepción.');
  end if;
  select * into m from members where gym_id::text=p_gym and upper(regexp_replace(coalesce(cedula,''),'[^a-zA-Z0-9]','','g'))=p_document;
  return jsonb_build_object('id',m.id,'name',m.name,'balance',greatest(coalesce(m.balance_due,0),0),
    'plan',m.plan,'end_date',m.next_payment,'fingerprint',qr_payment_fingerprint(p_gym,m.id::text),
    'pending',exists(select 1 from qr_payment_requests where gym_id=p_gym and member_id=m.id::text and status='pending'));
end $$;

create or replace function public.submit_qr_payment(p_data jsonb)
returns uuid language plpgsql security invoker set search_path=public as $$
declare
  v_gym text:=p_data->>'gym_id'; v_member text:=p_data->>'member_id';
  v_id uuid:=(p_data->>'id')::uuid; v_kind text:=p_data->>'kind';
  v_amount numeric:=(p_data->>'amount')::numeric; v_price numeric:=0;
  m public.members%rowtype; p public.plans%rowtype; s public.qr_payment_settings%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('qr-payment:' || v_gym,0));
  if exists(select 1 from qr_payment_requests where id=v_id and gym_id=v_gym and member_id=v_member) then return v_id; end if;
  select s1.* into s from qr_payment_settings s1 join gyms g on g.id::text=s1.gym_id
    where s1.gym_id=v_gym and s1.enabled and g.subscription in ('active','trial');
  if not found then raise exception 'Los pagos QR no están habilitados.'; end if;
  select * into m from members where id::text=v_member and gym_id::text=v_gym for update;
  if not found then raise exception 'No encontramos tu ficha. Consultá en recepción.'; end if;
  if qr_payment_fingerprint(v_gym,v_member) is distinct from p_data->>'fingerprint' then
    raise exception 'Tu saldo o plan cambió. Volvé a ingresar tu cédula para actualizar los datos.';
  end if;
  if exists(select 1 from qr_payment_requests where gym_id=v_gym and member_id=v_member and status='pending') then
    raise exception 'Ya tenés una solicitud pendiente. Consultá en recepción antes de enviar otra.';
  end if;
  if (select count(*) from qr_payment_requests where gym_id=v_gym and created_at>now()-interval '1 hour')>=100
    or (select count(*) from qr_payment_requests where gym_id=v_gym and member_id=v_member and created_at>now()-interval '1 day')>=10 then
    raise exception 'Se alcanzó el límite de solicitudes. Consultá en recepción.';
  end if;
  if v_kind='new_plan' then
    select * into p from plans where id::text=p_data->>'plan_id' and gym_id::text=v_gym and is_active and id::text=any(s.plan_ids);
    if not found then raise exception 'El plan no está disponible.'; end if;
    v_price:=p.price;
    if v_price is distinct from (p_data->>'quoted_plan_price')::numeric then
      raise exception 'El precio del plan cambió. Recargá el formulario para ver el importe actualizado.';
    end if;
  elsif v_kind <> 'balance' then raise exception 'Elegí un tipo de pago válido.';
  end if;
  if v_amount is null or v_amount<=0 or v_amount<>round(v_amount,2) or v_amount>greatest(coalesce(m.balance_due,0),0)+v_price then
    raise exception 'Revisá el importe: debe ser mayor a cero y no superar el total a pagar.';
  end if;
  if p_data->>'method'='Transferencia' and trim(s.transfer_instructions)='' then raise exception 'Las transferencias no están habilitadas.'; end if;
  insert into qr_payment_requests(id,gym_id,member_id,member_name,cedula,kind,plan_id,plan_name,plan_price,duration,duration_type,
    previous_plan,previous_end,balance_before,account_fingerprint,amount,method,card_brand,card_installments,receipt_path)
  values(v_id,v_gym,v_member,m.name,coalesce(m.cedula,''),v_kind,p.id::text,p.name,v_price,p.duration,p.duration_type,
    m.plan,m.next_payment,greatest(coalesce(m.balance_due,0),0),qr_payment_fingerprint(v_gym,v_member),v_amount,
    p_data->>'method',p_data->>'card_brand',(p_data->>'card_installments')::integer,p_data->>'receipt_path');
  return v_id;
end $$;

create or replace function public.review_qr_payment(p_gym text,p_id uuid,p_reviewer uuid,p_action text,p_start date,p_paid date,p_due date,p_note text default '')
returns jsonb language plpgsql security invoker set search_path=public as $$
declare
  r public.qr_payment_requests%rowtype; m public.members%rowtype; p public.plans%rowtype; old_plan public.plans%rowtype;
  v_end date; v_debt_paid numeric; v_new_paid numeric; v_ids text[]:='{}'; v_id text;
begin
  perform pg_advisory_xact_lock(hashtextextended('qr-payment:' || p_gym,0));
  if not exists(select 1 from gyms where id::text=p_gym and user_id=p_reviewer and subscription in ('active','trial')) then raise exception 'Sin permisos.'; end if;
  select * into r from qr_payment_requests where id=p_id and gym_id=p_gym for update;
  if not found then raise exception 'Solicitud no encontrada.'; end if;
  if r.status<>'pending' then return jsonb_build_object('status',r.status,'member_id',r.member_id); end if;
  if p_action='reject' then
    if trim(coalesce(p_note,''))='' then raise exception 'Indicá un motivo para rechazar.'; end if;
    update qr_payment_requests set status='rejected',reviewed_at=now(),reviewed_by=p_reviewer,review_note=p_note where id=p_id;
    return jsonb_build_object('status','rejected','member_id',r.member_id);
  end if;
  if p_action<>'approve' or p_paid is null or p_paid>(now() at time zone 'America/Montevideo')::date then raise exception 'Revisá la fecha de cobro.'; end if;
  select * into m from members where id::text=r.member_id and gym_id::text=p_gym for update;
  if not found then raise exception 'El socio ya no existe.'; end if;
  if qr_payment_fingerprint(p_gym,r.member_id) is distinct from r.account_fingerprint then
    raise exception 'El saldo, plan o pagos del socio cambiaron después del envío. Revisá la cuenta y rechazá esta solicitud para solicitar una actualizada.';
  end if;
  if r.remaining_balance>0 and (p_due is null or p_due<p_paid) then raise exception 'Indicá el vencimiento del saldo pendiente, igual o posterior al cobro.'; end if;
  if r.kind='new_plan' then
    if p_start is null then raise exception 'Indicá la fecha de inicio del nuevo plan.'; end if;
    select * into p from plans where id::text=r.plan_id and gym_id::text=p_gym and is_active;
    if not found then raise exception 'El plan fue eliminado o deshabilitado.'; end if;
    v_end:=(p_start+case r.duration_type when 'days' then make_interval(days=>r.duration)
      when 'months' then make_interval(months=>r.duration) when 'years' then make_interval(years=>r.duration) end)::date;
  end if;
  v_debt_paid:=least(r.balance_before,r.amount);
  v_new_paid:=r.amount-v_debt_paid;
  -- Registrar por separado el abono a la deuda y el importe del nuevo plan, sin duplicar ingresos.
  if v_debt_paid>0 then
    if (select count(*) from plans where gym_id::text=p_gym and name=r.previous_plan)=1 then
      select * into old_plan from plans where gym_id::text=p_gym and name=r.previous_plan;
    end if;
    v_id:=p_gym||'_payment_qr_'||p_id::text||'_debt';
    insert into payments(id,gym_id,member_id,member_name,amount,date,plan,method,card_brand,card_installments,type,description,plan_id)
    values(v_id,m.gym_id,m.id,m.name,v_debt_paid,p_paid,r.previous_plan,r.method,r.card_brand,r.card_installments,'plan',
      'Pago QR de saldo anterior. Solicitud '||p_id::text,old_plan.id);
    v_ids:=array_append(v_ids,v_id);
  end if;
  if r.kind='new_plan' then
    v_id:=p_gym||'_payment_qr_'||p_id::text||'_plan';
    insert into payments(id,gym_id,member_id,member_name,amount,date,start_date,plan,method,card_brand,card_installments,type,description,plan_id)
    values(v_id,m.gym_id,m.id,m.name,v_new_paid,p_paid,p_start,r.plan_name,r.method,r.card_brand,r.card_installments,'plan',
      'Nuevo plan por QR. Solicitud '||p_id::text||'. Saldo total pendiente: '||r.remaining_balance::text,p.id);
    v_ids:=array_append(v_ids,v_id);
    update members set plan=r.plan_name,plan_price=r.plan_price,balance_due=r.remaining_balance,last_payment=p_start,
      next_payment=v_end,next_installment_due=case when r.remaining_balance>0 then p_due else v_end end,
      status=case when v_end>=(now() at time zone 'America/Montevideo')::date then 'active'
        when v_end>=(now() at time zone 'America/Montevideo')::date-30 then 'expired' else 'inactive' end
      where id=m.id;
  else
    update members set balance_due=r.remaining_balance,last_payment=p_paid,
      next_installment_due=case when r.remaining_balance>0 then p_due else null end where id=m.id;
  end if;
  update qr_payment_requests set status='approved',reviewed_at=now(),reviewed_by=p_reviewer,review_note=p_note,
    start_date=case when r.kind='new_plan' then p_start else null end,payment_date=p_paid,
    next_due=case when r.remaining_balance>0 then p_due else null end,payment_ids=v_ids where id=p_id;
  return jsonb_build_object('status','approved','member_id',r.member_id);
end $$;

revoke all on function public.qr_payment_fingerprint(text,text) from public,anon,authenticated;
revoke all on function public.lookup_qr_payment_member(text,text,text) from public,anon,authenticated;
revoke all on function public.submit_qr_payment(jsonb) from public,anon,authenticated;
revoke all on function public.review_qr_payment(text,uuid,uuid,text,date,date,date,text) from public,anon,authenticated;
grant execute on function public.qr_payment_fingerprint(text,text) to service_role;
grant execute on function public.lookup_qr_payment_member(text,text,text) to service_role;
grant execute on function public.submit_qr_payment(jsonb) to service_role;
grant execute on function public.review_qr_payment(text,uuid,uuid,text,date,date,date,text) to service_role;
commit;
