import { NextResponse } from "next/server";
import { createClient as createSupabase } from "@supabase/supabase-js";
import { authorizeGymRequest } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase-server";
import { MAX_AUDIO_BYTES, transcribeRequest } from "@/lib/voice-transcribe";
import { DEFAULT_SETTINGS, allows, chat, execute, summarize, validInput, verifyProposal, type AgentSettings } from "@/lib/assistant-agent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const reply = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// Cliente con la sesión de quien escribe: las altas de socios pasan por las mismas reglas y permisos que la pantalla.
const userClient = (request: Request) => createSupabase(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
  auth: { persistSession: false }, global: { headers: { Authorization: request.headers.get("authorization") ?? "" } } });

async function load(gymId: string): Promise<{ settings: AgentSettings; ready: boolean; members: boolean }> {
  const db = createClient();
  let { data, error } = await db.from("gym_ai_assistant").select("enabled, allow_classes, allow_leads, allow_members, instructions").eq("gym_id", gymId).maybeSingle();
  if (error) { // sin la columna nueva (SQL 004 pendiente) el asistente sigue andando sin altas de socios
    const old = await db.from("gym_ai_assistant").select("enabled, allow_classes, allow_leads, instructions").eq("gym_id", gymId).maybeSingle();
    if (old.error) return { settings: DEFAULT_SETTINGS, ready: false, members: false }; // la tabla todavía no existe: queda apagado
    return { settings: { ...DEFAULT_SETTINGS, ...(old.data ?? {}), allow_members: false } as AgentSettings, ready: true, members: false };
  }
  return { settings: data ? ({ ...DEFAULT_SETTINGS, ...data } as AgentSettings) : DEFAULT_SETTINGS, ready: true, members: true };
}

export async function GET(request: Request) {
  const gymId = new URL(request.url).searchParams.get("gymId") ?? "";
  const auth = await authorizeGymRequest(request, gymId);
  if ("error" in auth) return auth.error;
  const { settings, ready, members } = await load(auth.gymId);
  return reply(200, { settings, ready, membersReady: members, aiConfigured: !!process.env.OPENAI_API_KEY });
}

export async function PUT(request: Request) {
  const body = await request.json().catch(() => null) as any;
  const auth = await authorizeGymRequest(request, String(body?.gymId ?? ""));
  if ("error" in auth) return auth.error;
  const s = body?.settings;
  if (!s || typeof s.enabled !== "boolean" || typeof s.allow_classes !== "boolean" || typeof s.allow_leads !== "boolean" || (s.allow_members !== undefined && typeof s.allow_members !== "boolean") || typeof s.instructions !== "string" || s.instructions.length > 2000) return reply(400, { error: "Revisá los datos del asistente." });
  const base = { gym_id: auth.gymId, enabled: s.enabled, allow_classes: s.allow_classes, allow_leads: s.allow_leads, instructions: s.instructions.trim(), updated_at: new Date().toISOString() };
  let { error } = await createClient().from("gym_ai_assistant").upsert({ ...base, allow_members: s.allow_members === true });
  if (error && s.allow_members !== true) error = (await createClient().from("gym_ai_assistant").upsert(base)).error; // columna nueva todavía no creada
  if (error) return reply(500, { error: "No se pudo guardar. Falta ejecutar el SQL 003 del asistente virtual." });
  return reply(200, { ok: true });
}

export async function POST(request: Request) {
  // Dictado por voz: multipart con el audio. Se transcribe y se devuelve solo el texto (el audio no se guarda).
  if ((request.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const length = Number(request.headers.get("content-length"));
    if (!Number.isFinite(length) || length <= 0 || length > MAX_AUDIO_BYTES + 20000) return reply(413, { error: "El audio es demasiado largo (máximo 3 minutos)." });
    const form = await request.formData().catch(() => null);
    if (!form) return reply(400, { error: "Solicitud inválida." });
    const auth = await authorizeGymRequest(request, String(form.get("gymId") ?? ""));
    if ("error" in auth) return auth.error;
    if (!(await load(auth.gymId)).settings.enabled) return reply(403, { error: "El asistente virtual está apagado en este gimnasio." });
    const r = await transcribeRequest(form, process.env.OPENAI_API_KEY);
    return "error" in r ? reply(r.status, { error: r.error }) : reply(200, { text: r.text });
  }
  const raw = await request.text();
  if (raw.length > 60000) return reply(413, { error: "El mensaje es demasiado largo." });
  let body: any; try { body = JSON.parse(raw); } catch { return reply(400, { error: "Solicitud inválida." }); }
  const auth = await authorizeGymRequest(request, String(body?.gymId ?? ""));
  if ("error" in auth) return auth.error;
  const { settings } = await load(auth.gymId);
  if (!settings.enabled) return reply(403, { error: "El asistente virtual está apagado en este gimnasio." });
  if (body.op === "chat") {
    if (!validInput(body.messages)) return reply(400, { error: "Solicitud inválida." });
    const { data: gym } = await createClient().from("gyms").select("name").eq("id", auth.gymId).maybeSingle();
    try { return reply(200, await chat(auth.gymId, gym?.name ?? "el gimnasio", settings, body.messages, userClient(request))); }
    catch (e: any) {
      console.error("assistant_agent_failure", String(e?.message ?? "error").slice(0, 60));
      return reply(503, { error: e?.message === "ai_not_configured" ? "Falta configurar la clave de IA (OPENAI_API_KEY) en el servidor." : "La IA no respondió. Probá de nuevo." });
    }
  }
  if (body.op === "confirm") {
    let action; try { action = verifyProposal(auth.gymId, body.proposal, Date.now()); } catch { return reply(503, { error: "El asistente no está configurado en el servidor." }); }
    if (!action) return reply(400, { error: "La propuesta venció. Pedímelo de nuevo." });
    if (!allows(settings, action.kind)) return reply(403, { error: "Esa acción está desactivada en la configuración." });
    try { await execute(createClient(), auth.gymId, action, Date.now(), userClient(request)); }
    catch (e: any) {
      const m = String(e?.message);
      console.error("assistant_agent_write_failure", m.slice(0, 40));
      if (m === "exists") return reply(409, { error: "Eso ya existe en el sistema. No se guardó nada." });
      if (m === "is_member") return reply(409, { error: "Ese celular o cédula ya es de un socio. No se guardó nada." });
      if (m === "has_balance") return reply(409, { error: "Ese socio tiene saldo pendiente: pedime cobrar el saldo. No se guardó nada." });
      if (m === "balance_changed") return reply(409, { error: "El saldo del socio cambió mientras tanto. Pedímelo de nuevo. No se guardó nada." });
      if (m === "plan_changed") return reply(409, { error: "El plan cambió de precio o duración mientras tanto. Pedímelo de nuevo. No se guardó nada." });
      return reply(502, { error: "No se pudo guardar en el sistema. No se guardó nada." });
    }
    return reply(200, { ok: true, done: summarize(action) });
  }
  return reply(400, { error: "Solicitud inválida." });
}
