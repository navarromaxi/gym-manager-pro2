-- Gym database, after 001 (and any of 002-004). Re-runnable. Does NOT rewrite the existing function: it wraps it.
-- "lookup" also returns the prospect status (to offer a new date to whoever staff marked as "No asistió"), and the new
-- "status" operation marks a silent lead as "Inactivo" (and brings it back when the person writes again).
BEGIN;
ALTER TABLE assistant_private.links ADD COLUMN IF NOT EXISTS auto_inactive boolean NOT NULL DEFAULT false;
DO $$ BEGIN
 IF to_regprocedure('public.assistant_gym_base_v1(text,text,jsonb,text)') IS NULL THEN
  ALTER FUNCTION public.assistant_gym_v1(text,text,jsonb,text) RENAME TO assistant_gym_base_v1;
 END IF;
END $$;

CREATE OR REPLACE FUNCTION public.assistant_gym_v1(p_token_hash text,p_operation text,p_args jsonb,p_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE client assistant_private.clients%rowtype; r jsonb; n text; pid text; pc integer;
BEGIN
 IF p_operation IS DISTINCT FROM 'status' THEN
  r:=public.assistant_gym_base_v1(p_token_hash,p_operation,p_args,p_key);
  IF p_operation='lookup' AND r->>'ok'='true' AND r->'result'->>'prospectId' IS NOT NULL THEN
   r:=jsonb_set(r,'{result,status}',coalesce((SELECT to_jsonb(p.status) FROM public.prospects p
     JOIN assistant_private.clients c ON c.gym_id=p.gym_id AND c.token_hash=p_token_hash
     WHERE p.id=r->'result'->>'prospectId'),'null'));
  END IF;
  RETURN r;
 END IF;
 SELECT * INTO client FROM assistant_private.clients WHERE token_hash=p_token_hash;
 IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'code','unauthorized'); END IF;
 IF NOT client.enabled THEN RETURN jsonb_build_object('ok',false,'code','disabled'); END IF;
 n:=p_args->>'phone';
 IF n IS NULL OR n !~ '^[1-9][0-9]{7,14}$' THEN RETURN jsonb_build_object('ok',false,'code','invalid_phone'); END IF;
 IF p_args->>'state' IS NULL OR p_args->>'state' NOT IN ('inactive','active') THEN RETURN jsonb_build_object('ok',false,'code','invalid_request'); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(client.gym_id||':'||n,0));
 SELECT count(*),min(p.id) INTO pc,pid FROM public.prospects p WHERE p.gym_id=client.gym_id AND assistant_private.phone(p.phone)=n;
 IF pc>1 THEN RETURN jsonb_build_object('ok',false,'code','ambiguous_contact'); END IF;
 IF pid IS NULL THEN RETURN jsonb_build_object('ok',false,'code','contact_required'); END IF;
 INSERT INTO assistant_private.links(gym_id,prospect_id,phone) VALUES(client.gym_id,pid,n) ON CONFLICT DO NOTHING;
 -- updated_at is left alone on purpose: 004 rebuilds the family notes when it changes.
 IF p_args->>'state'='inactive' THEN
  -- Only a lead that nobody has moved yet; whatever staff loaded stays.
  UPDATE public.prospects SET status='contact_later' WHERE gym_id=client.gym_id AND id=pid AND status IN ('new','contacted');
  IF FOUND THEN UPDATE assistant_private.links SET auto_inactive=true WHERE gym_id=client.gym_id AND prospect_id=pid; END IF;
 ELSE
  UPDATE public.prospects p SET status='new' WHERE p.gym_id=client.gym_id AND p.id=pid AND p.status='contact_later'
   AND EXISTS(SELECT 1 FROM assistant_private.links l WHERE l.gym_id=client.gym_id AND l.prospect_id=pid AND l.auto_inactive);
  UPDATE assistant_private.links SET auto_inactive=false WHERE gym_id=client.gym_id AND prospect_id=pid;
 END IF;
 RETURN jsonb_build_object('ok',true,'result',jsonb_build_object('saved',true));
END $$;
REVOKE ALL ON FUNCTION public.assistant_gym_base_v1(text,text,jsonb,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.assistant_gym_v1(text,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.assistant_gym_v1(text,text,jsonb,text) TO service_role;
COMMIT;
