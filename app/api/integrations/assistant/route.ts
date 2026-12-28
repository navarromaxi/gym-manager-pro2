import { createHash } from 'node:crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const operations: Record<string, string[]> = {
  catalog: [], lookup: ['phone'], upsert: ['phone','name','interest','referral'],
  schedule: ['phone','slotId'], attendance: ['phone','attended'], close: ['phone'], status: ['phone','state']
};
const reply = (status: number, body: unknown) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store' }
});

// Self-contained Next.js route. The database resolves the gym from a hashed token.
// No anon-key fallback and no gym identifier from the caller.
export async function POST(request: Request): Promise<Response> {
  const auth = request.headers.get('authorization') ?? '';
  if (!/^Bearer [A-Za-z0-9_-]{32,256}$/.test(auth)) return reply(401,{error:'unauthorized'});
  if (!request.headers.get('content-type')?.startsWith('application/json')) return reply(415,{error:'json_required'});
  try {
    const reader = request.body?.getReader();
    if (!reader) return reply(400,{error:'invalid_request'});
    const chunks: Uint8Array[] = []; let length = 0;
    while (true) {
      const {value,done} = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > 16384) { await reader.cancel(); return reply(413,{error:'request_too_large'}); }
      chunks.push(value);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || body.version !== 1 || typeof body.operation !== 'string' || !Object.hasOwn(operations,body.operation)
      || !body.args || typeof body.args !== 'object' || Array.isArray(body.args)
      || Object.keys(body).some(k => !['version','operation','args'].includes(k))
      || Object.keys(body.args).some(k => !operations[body.operation].includes(k))) return reply(400,{error:'invalid_request'});
    const a = body.args, op = body.operation;
    if (op !== 'catalog' && (typeof a.phone !== 'string' || !/^[1-9]\d{7,14}$/.test(a.phone))) return reply(400,{error:'invalid_phone'});
    if (op === 'upsert' && (typeof a.name !== 'string' || !a.name.trim() || a.name.length>120 || typeof a.interest !== 'string' || !a.interest.trim() || a.interest.length>200)) return reply(400,{error:'invalid_contact'});
    if (a.referral !== undefined && (!a.referral || typeof a.referral !== 'object' || Array.isArray(a.referral)
      || Object.entries(a.referral).some(([k,v]) => !['sourceId','sourceUrl','ctwaClid'].includes(k) || typeof v!=='string' || v.length>1000))) return reply(400,{error:'invalid_referral'});
    if (op === 'schedule' && (typeof a.slotId !== 'string' || !a.slotId || a.slotId.length>300)) return reply(400,{error:'invalid_slot'});
    if (op === 'attendance' && typeof a.attended !== 'boolean') return reply(400,{error:'invalid_attendance'});
    if (op === 'status' && a.state !== 'inactive' && a.state !== 'active') return reply(400,{error:'invalid_request'});
    const key = request.headers.get('idempotency-key');
    if (!['catalog','lookup'].includes(op) && (!key || !/^[\x21-\x7e]{1,200}$/.test(key))) return reply(400,{error:'idempotency_required'});
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey) return reply(503,{error:'integration_not_configured'});
    const endpoint = new URL('/rest/v1/rpc/assistant_gym_v1',url);
    if (endpoint.protocol !== 'https:') return reply(503,{error:'integration_not_configured'});
    const result = await fetch(endpoint,{
      method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
      headers:{'content-type':'application/json',apikey:serviceKey,authorization:`Bearer ${serviceKey}`},
      body:JSON.stringify({p_token_hash:createHash('sha256').update(auth.slice(7)).digest('hex'),p_operation:op,p_args:a,p_key:key})
    });
    if (!result.ok) return reply(503,{error:'integration_unavailable'});
    const data = await result.json();
    if (data?.ok !== true) {
      const code = String(data?.code ?? 'integration_unavailable');
      const status = code === 'unauthorized' ? 401 : code.startsWith('invalid_') ? 400 : code === 'disabled' ? 403 : 409;
      const safe = ['unauthorized','disabled','invalid_request','invalid_phone','invalid_contact','invalid_slot','invalid_attendance','invalid_key','idempotency_conflict','ambiguous_contact','unavailable','contact_required','member_exists','not_finished','capacity_adapter_required'];
      return reply(status,{error:safe.includes(code) ? code : 'integration_unavailable'});
    }
    return reply(200,{version:1,ok:true,result:data.result});
  } catch (error) {
    return reply(error instanceof SyntaxError ? 400 : 503,{error:error instanceof SyntaxError ? 'invalid_json' : 'integration_unavailable'});
  }
}
