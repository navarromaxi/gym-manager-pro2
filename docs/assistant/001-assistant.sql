-- Apply to the GYM database, in staging first. No credentials or demo data here.
-- Existing tables required: gyms, prospects, members, plans, activities.
BEGIN;
CREATE SCHEMA IF NOT EXISTS assistant_private;
REVOKE ALL ON SCHEMA assistant_private FROM PUBLIC, anon, authenticated;

CREATE TABLE assistant_private.clients (
 token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
 gym_id text NOT NULL REFERENCES public.gyms(id),
 enabled boolean NOT NULL DEFAULT false,
 timezone text NOT NULL DEFAULT 'America/Montevideo' CHECK(timezone='America/Montevideo'),
 currency text NOT NULL DEFAULT 'UYU',
 fallback_duration_minutes integer NOT NULL DEFAULT 60 CHECK(fallback_duration_minutes BETWEEN 15 AND 480),
 capacity_enabled boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE assistant_private.requests (
 gym_id text NOT NULL REFERENCES public.gyms(id), key text NOT NULL,
 request jsonb NOT NULL, response jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(gym_id,key)
);
-- No prospect FK: conversion currently deletes prospects. Keep origin and reference.
CREATE TABLE assistant_private.links (
 gym_id text NOT NULL REFERENCES public.gyms(id), prospect_id text NOT NULL,
 phone text NOT NULL, referral jsonb,
 member_id text, linkage_method text,
 trial_id uuid, trial_version uuid, starts_at timestamptz, ends_at timestamptz,
 declared_attendance boolean, declared_at timestamptz, closed boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(gym_id,prospect_id)
);
CREATE INDEX assistant_links_phone ON assistant_private.links(gym_id,phone);
ALTER TABLE assistant_private.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_private.requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE assistant_private.links ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION assistant_private.phone(p_text text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog AS $$
DECLARE n text;
BEGIN
 n := regexp_replace(coalesce(p_text,''),'[^0-9]','','g');
 IF n ~ '^09[0-9]{7}$' THEN n := '598'||substring(n FROM 2);
 ELSIF n ~ '^9[0-9]{7}$' AND p_text NOT LIKE '+%' THEN n := '598'||n;
 ELSIF n LIKE '00%' THEN n := substring(n FROM 3); END IF;
 IF n !~ '^[1-9][0-9]{7,14}$' THEN RETURN NULL; END IF;
 RETURN n;
END $$;

CREATE INDEX assistant_prospect_phone_lookup ON public.prospects(gym_id,assistant_private.phone(phone));
CREATE INDEX assistant_member_phone_lookup ON public.members(gym_id,assistant_private.phone(phone));

-- Serialize normalized-phone writes from BOTH the integration and existing UI.
-- Existing ambiguous records are not merged or rewritten; lookup rejects them.
CREATE FUNCTION assistant_private.guard_phone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE n text; duplicates integer;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM assistant_private.clients c WHERE c.gym_id=NEW.gym_id AND c.enabled) THEN RETURN NEW; END IF;
 n := assistant_private.phone(NEW.phone);
 IF n IS NULL THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.gym_id||':'||n,0));
 IF TG_OP='UPDATE' THEN
   IF NEW.gym_id=OLD.gym_id AND n IS NOT DISTINCT FROM assistant_private.phone(OLD.phone) THEN RETURN NEW; END IF;
 END IF;
 IF TG_TABLE_NAME='prospects' THEN
   SELECT count(*) INTO duplicates FROM public.prospects p WHERE p.gym_id=NEW.gym_id
     AND assistant_private.phone(p.phone)=n AND p.id<>NEW.id;
 ELSE
   SELECT count(*) INTO duplicates FROM public.members m WHERE m.gym_id=NEW.gym_id
     AND assistant_private.phone(m.phone)=n AND m.id<>NEW.id;
 END IF;
 IF duplicates>0 THEN RAISE EXCEPTION USING ERRCODE='23505',MESSAGE='assistant_duplicate_phone'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER assistant_prospect_phone BEFORE INSERT OR UPDATE OF phone,gym_id ON public.prospects
FOR EACH ROW EXECUTE FUNCTION assistant_private.guard_phone();

-- Project existing activity schedules into bounded trial offers, no copied catalog.
CREATE FUNCTION assistant_private.slots(p_gym text,p_fallback integer)
RETURNS TABLE(id text,activity text,starts_at timestamptz,ends_at timestamptz)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH schedules AS (
  SELECT a.id::text aid,a.name,s.item,
   CASE lower(s.item->>'day') WHEN 'lunes' THEN 1 WHEN 'martes' THEN 2 WHEN 'miércoles' THEN 3 WHEN 'miercoles' THEN 3
    WHEN 'jueves' THEN 4 WHEN 'viernes' THEN 5 WHEN 'sábado' THEN 6 WHEN 'sabado' THEN 6 WHEN 'domingo' THEN 7 END weekday,
   CASE WHEN s.item->>'startTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN (s.item->>'startTime')::time END start_time,
   CASE WHEN s.item->>'endTime' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN (s.item->>'endTime')::time END end_time
  FROM public.activities a CROSS JOIN LATERAL jsonb_array_elements(
   CASE WHEN jsonb_typeof(to_jsonb(a)->'schedule')='array' THEN to_jsonb(a)->'schedule' ELSE '[]'::jsonb END) s(item)
  WHERE a.gym_id=p_gym AND a.is_active=true
 ), dated AS (
  SELECT s.*,d::date AS class_date FROM schedules s CROSS JOIN generate_series(
   (now() AT TIME ZONE 'America/Montevideo')::date,
   (now() AT TIME ZONE 'America/Montevideo')::date+14,interval '1 day') d
  WHERE extract(isodow FROM d)=s.weekday AND start_time IS NOT NULL
 ), times AS (
  SELECT aid,name,(class_date+start_time) AT TIME ZONE 'America/Montevideo' start_at,
   CASE WHEN end_time IS NOT NULL THEN
    (class_date+end_time+CASE WHEN end_time<=start_time THEN interval '1 day' ELSE interval '0' END) AT TIME ZONE 'America/Montevideo'
   ELSE ((class_date+start_time) AT TIME ZONE 'America/Montevideo')+make_interval(mins=>p_fallback) END end_at
  FROM dated
 ) SELECT DISTINCT aid||'@'||to_char(start_at AT TIME ZONE 'UTC','YYYYMMDDHH24MI'),name,start_at,end_at
 FROM times WHERE start_at>now() AND end_at>start_at ORDER BY start_at,1 LIMIT 100;
$$;

CREATE FUNCTION public.assistant_gym_v1(p_token_hash text,p_operation text,p_args jsonb,p_key text DEFAULT NULL)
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
  RETURN jsonb_build_object('ok',true,'result',jsonb_build_object('prospectId',pid,'memberLinked',mc=1));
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

-- Retain an explicit prospect→member link from conversions, even after deletion.
ALTER TABLE public.members ADD COLUMN IF NOT EXISTS assistant_source_prospect_id text;
CREATE FUNCTION assistant_private.link_conversion() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.assistant_source_prospect_id IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
  IF NEW.assistant_source_prospect_id IS NOT DISTINCT FROM OLD.assistant_source_prospect_id AND NEW.gym_id=OLD.gym_id THEN RETURN NEW; END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.prospects p WHERE p.gym_id=NEW.gym_id AND p.id=NEW.assistant_source_prospect_id)
   THEN RAISE EXCEPTION USING ERRCODE='23503',MESSAGE='assistant_invalid_source_prospect'; END IF;
 INSERT INTO assistant_private.links(gym_id,prospect_id,phone,member_id,linkage_method,closed)
 SELECT NEW.gym_id,p.id,coalesce(assistant_private.phone(p.phone),''),NEW.id,'explicit_conversion',true
 FROM public.prospects p WHERE p.gym_id=NEW.gym_id AND p.id=NEW.assistant_source_prospect_id
 ON CONFLICT(gym_id,prospect_id) DO UPDATE SET member_id=excluded.member_id,linkage_method='explicit_conversion',closed=true,updated_at=now();
 RETURN NEW;
END $$;
CREATE TRIGGER assistant_conversion AFTER INSERT OR UPDATE OF assistant_source_prospect_id ON public.members
FOR EACH ROW EXECUTE FUNCTION assistant_private.link_conversion();

REVOKE ALL ON ALL TABLES IN SCHEMA assistant_private FROM PUBLIC,anon,authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA assistant_private FROM PUBLIC,anon,authenticated;
-- Expression indexes also run during ordinary UI writes. This pure normalizer
-- needs EXECUTE there; it reads no tables. Schema/table access remains denied.
GRANT EXECUTE ON FUNCTION assistant_private.phone(text) TO PUBLIC;
REVOKE ALL ON FUNCTION public.assistant_gym_v1(text,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.assistant_gym_v1(text,text,jsonb,text) TO service_role;
COMMIT;
