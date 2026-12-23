-- Gimnasio (proyecto gym-manager-pro2). Requiere 001-assistant.sql. Reejecutable.
-- La consulta "lookup" del asistente reconoce a un socio por los ULTIMOS 8 DIGITOS del celular (solo lectura; no cambia upsert/schedule).
BEGIN;
CREATE OR REPLACE FUNCTION public.assistant_gym_v1(p_token_hash text,p_operation text,p_args jsonb,p_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 client assistant_private.clients%rowtype; old assistant_private.requests%rowtype;
 link assistant_private.links%rowtype; slot record;
 n text; pid text; mid text; pc integer; mc integer; result jsonb; request_body jsonb;
 slot_list jsonb; plan_list jsonb; activity_list jsonb; new_version uuid; trial uuid;
BEGIN
 SELECT * INTO client FROM assistant_private.clients WHERE token_hash=p_token_hash;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','unauthorized'); END IF;
 IF NOT client.enabled THEN RETURN jsonb_build_object('ok',false,'code','disabled'); END IF;
 IF p_operation IS NULL OR p_operation NOT IN ('catalog','lookup','upsert','schedule','attendance','close')
  OR p_args IS NULL OR jsonb_typeof(p_args)<>'object' OR p_args ? 'gym_id' OR p_args ? 'tenant'
 THEN RETURN jsonb_build_object('ok',false,'code','invalid_request'); END IF;
 IF p_operation='catalog' THEN
  SELECT coalesce(jsonb_agg(name ORDER BY name),'[]') INTO activity_list FROM
    (SELECT a.name FROM public.activities a WHERE a.gym_id=client.gym_id AND a.is_active=true ORDER BY a.name LIMIT 100) a;
  SELECT coalesce(jsonb_agg(jsonb_build_object('name',name,'price',price,'currency',client.currency) ORDER BY name),'[]') INTO plan_list FROM
    (SELECT p.name,p.price FROM public.plans p WHERE p.gym_id=client.gym_id AND p.is_active=true ORDER BY p.name LIMIT 100) p;
  IF client.capacity_enabled THEN
   -- This pilot uses activity schedules, not member class reservations. Fail closed.
   RETURN jsonb_build_object('ok',false,'code','capacity_adapter_required');
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.id,'activity',s.activity,'startsAt',s.starts_at,'endsAt',s.ends_at) ORDER BY s.starts_at),'[]')
   INTO slot_list FROM assistant_private.slots(client.gym_id,client.fallback_duration_minutes) s;
  RETURN jsonb_build_object('ok',true,'result',jsonb_build_object('activities',activity_list,'plans',plan_list,'slots',slot_list,'capacityEnabled',false));
 END IF;
 n := p_args->>'phone';
 IF n IS NULL OR n !~ '^[1-9][0-9]{7,14}$' THEN RETURN jsonb_build_object('ok',false,'code','invalid_phone'); END IF;
 -- All integration writes and UI phone changes share this lock.
 PERFORM pg_advisory_xact_lock(hashtextextended(client.gym_id||':'||n,0));
 IF p_operation<>'lookup' THEN
  IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 THEN RETURN jsonb_build_object('ok',false,'code','invalid_key'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(client.gym_id||':key:'||p_key,0));
  request_body := jsonb_build_object('operation',p_operation,'args',p_args);
  SELECT * INTO old FROM assistant_private.requests WHERE gym_id=client.gym_id AND key=p_key;
  IF FOUND THEN
   IF old.request<>request_body THEN RETURN jsonb_build_object('ok',false,'code','idempotency_conflict'); END IF;
   RETURN old.response;
  END IF;
 END IF;
 SELECT count(*),min(p.id) INTO pc,pid FROM public.prospects p WHERE p.gym_id=client.gym_id AND assistant_private.phone(p.phone)=n;
 SELECT count(*),min(m.id) INTO mc,mid FROM public.members m WHERE m.gym_id=client.gym_id AND assistant_private.phone(m.phone)=n;
 IF pc>1 OR mc>1 THEN RETURN jsonb_build_object('ok',false,'code','ambiguous_contact'); END IF;
 IF p_operation='lookup' THEN
  -- Signal only; never return personal, financial or medical details.
  -- Un celular se considera socio si coinciden sus ultimos 8 digitos (tolera formatos raros y digitos de mas al inicio).
  SELECT count(*) INTO mc FROM public.members m WHERE m.gym_id=client.gym_id
   AND length(regexp_replace(coalesce(m.phone,''),'[^0-9]','','g'))>=8
   AND right(regexp_replace(m.phone,'[^0-9]','','g'),8)=right(n,8);
  RETURN jsonb_build_object('ok',true,'result',jsonb_build_object('prospectId',pid,'memberLinked',mc>=1));
 END IF;
 IF mc=1 AND p_operation IN ('upsert','schedule') THEN RETURN jsonb_build_object('ok',false,'code','member_exists'); END IF;
 IF p_operation='upsert' THEN
  IF coalesce(length(trim(p_args->>'name')),0) NOT BETWEEN 1 AND 120 OR coalesce(length(trim(p_args->>'interest')),0) NOT BETWEEN 1 AND 200
   THEN RETURN jsonb_build_object('ok',false,'code','invalid_contact'); END IF;
  IF pid IS NULL THEN
   pid := 'assistant_'||gen_random_uuid()::text;
   INSERT INTO public.prospects(id,gym_id,name,phone,email,contact_date,interest,status,notes)
    VALUES(pid,client.gym_id,trim(p_args->>'name'),n,'',(now() AT TIME ZONE client.timezone)::date,trim(p_args->>'interest'),'new','');
  ELSE
   UPDATE public.prospects SET name=trim(p_args->>'name'),interest=trim(p_args->>'interest') WHERE gym_id=client.gym_id AND id=pid;
  END IF;
  INSERT INTO assistant_private.links(gym_id,prospect_id,phone,referral) VALUES(client.gym_id,pid,n,p_args->'referral')
   ON CONFLICT(gym_id,prospect_id) DO UPDATE SET referral=coalesce(assistant_private.links.referral,excluded.referral),updated_at=now();
  result := jsonb_build_object('prospectId',pid,'memberLinked',false);
 ELSE
  IF pid IS NULL THEN RETURN jsonb_build_object('ok',false,'code','contact_required'); END IF;
  INSERT INTO assistant_private.links(gym_id,prospect_id,phone) VALUES(client.gym_id,pid,n) ON CONFLICT DO NOTHING;
  SELECT * INTO link FROM assistant_private.links WHERE gym_id=client.gym_id AND prospect_id=pid FOR UPDATE;
  IF p_operation='schedule' THEN
   IF client.capacity_enabled THEN RETURN jsonb_build_object('ok',false,'code','capacity_adapter_required'); END IF;
   SELECT * INTO slot FROM assistant_private.slots(client.gym_id,client.fallback_duration_minutes) s WHERE s.id=p_args->>'slotId';
   IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','unavailable'); END IF;
   trial := coalesce(link.trial_id,gen_random_uuid()); new_version := gen_random_uuid();
   UPDATE public.prospects SET scheduled_date=(slot.starts_at AT TIME ZONE client.timezone)::date,
    scheduled_time=(slot.starts_at AT TIME ZONE client.timezone)::time,status='trial_scheduled'
    WHERE gym_id=client.gym_id AND id=pid;
   UPDATE assistant_private.links SET trial_id=trial,trial_version=new_version,starts_at=slot.starts_at,ends_at=slot.ends_at,
    declared_attendance=NULL,declared_at=NULL,closed=false,updated_at=now() WHERE gym_id=client.gym_id AND prospect_id=pid;
   result := jsonb_build_object('id',trial,'version',new_version,'startsAt',slot.starts_at,'endsAt',slot.ends_at);
  ELSIF p_operation='attendance' THEN
   IF jsonb_typeof(p_args->'attended') IS DISTINCT FROM 'boolean' THEN RETURN jsonb_build_object('ok',false,'code','invalid_attendance'); END IF;
   IF link.ends_at IS NULL OR link.ends_at>now() THEN RETURN jsonb_build_object('ok',false,'code','not_finished'); END IF;
   UPDATE assistant_private.links SET declared_attendance=(p_args->>'attended')::boolean,declared_at=now(),updated_at=now()
    WHERE gym_id=client.gym_id AND prospect_id=pid;
   -- Keep commercial state separate; never map a no-show to disinterest.
   result := jsonb_build_object('saved',true);
  ELSIF p_operation='close' THEN
   UPDATE assistant_private.links SET closed=true,updated_at=now() WHERE gym_id=client.gym_id AND prospect_id=pid;
   -- Stop the existing daily email reminder too; retain the historic trial in links.
   UPDATE public.prospects SET scheduled_date=NULL,scheduled_time=NULL WHERE gym_id=client.gym_id AND id=pid;
   -- The legacy UI incorrectly labels not_interested as no_asistio. Do not reuse it.
   result := jsonb_build_object('saved',true);
  END IF;
 END IF;
 result := jsonb_build_object('ok',true,'result',result);
 INSERT INTO assistant_private.requests(gym_id,key,request,response) VALUES(client.gym_id,p_key,request_body,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.assistant_gym_v1(text,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.assistant_gym_v1(text,text,jsonb,text) TO service_role;
COMMIT;
