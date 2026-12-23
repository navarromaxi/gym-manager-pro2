import { NextResponse } from "next/server";
import { authorizeGymRequest } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase-server";
import { DEFAULT_SETTINGS, allows, chat, execute, summarize, validInput, verifyProposal, type AgentSettings } from "@/lib/assistant-agent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reply = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function load(gymId: string): Promise<{ settings: AgentSettings; ready: boolean }> {
  const { data, error } = await createClient().from("gym_ai_assistant").select("enabled, allow_classes, allow_leads, instructions").eq("gym_id", gymId).maybeSingle();
  if (error) return { settings: DEFAULT_SETTINGS, ready: false }; // la tabla todavía no existe: queda apagado
  return { settings: data ? (data as AgentSettings) : DEFAULT_SETTINGS, ready: true };
}

export async function GET(request: Request) {
  const gymId = new URL(request.url).searchParams.get("gymId") ?? "";
  const auth = await authorizeGymRequest(request, gymId);
  if ("error" in auth) return auth.error;
  const { settings, ready } = await load(auth.gymId);
  return reply(200, { settings, ready, aiConfigured: !!process.env.OPENAI_API_KEY });
}

export async function PUT(request: Request) {
  const body = await request.json().catch(() => null) as any;
  const auth = await authorizeGymRequest(request, String(body?.gymId ?? ""));
  if ("error" in auth) return auth.error;
  const s = body?.settings;
  if (!s || typeof s.enabled !== "boolean" || typeof s.allow_classes !== "boolean" || typeof s.allow_leads !== "boolean" || typeof s.instructions !== "string" || s.instructions.length > 2000) return reply(400, { error: "Revisá los datos del asistente." });
  const { error } = await createClient().from("gym_ai_assistant").upsert({ gym_id: auth.gymId, enabled: s.enabled, allow_classes: s.allow_classes, allow_leads: s.allow_leads, instructions: s.instructions.trim(), updated_at: new Date().toISOString() });
  if (error) return reply(500, { error: "No se pudo guardar. Falta ejecutar el SQL 003 del asistente virtual." });
  return reply(200, { ok: true });
}

export async function POST(request: Request) {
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
    try { return reply(200, await chat(auth.gymId, gym?.name ?? "el gimnasio", settings, body.messages)); }
    catch (e: any) {
      console.error("assistant_agent_failure", String(e?.message ?? "error").slice(0, 60));
      return reply(503, { error: e?.message === "ai_not_configured" ? "Falta configurar la clave de IA (OPENAI_API_KEY) en el servidor." : "La IA no respondió. Probá de nuevo." });
    }
  }
  if (body.op === "confirm") {
    let action; try { action = verifyProposal(auth.gymId, body.proposal, Date.now()); } catch { return reply(503, { error: "El asistente no está configurado en el servidor." }); }
    if (!action) return reply(400, { error: "La propuesta venció. Pedímelo de nuevo." });
    if (!allows(settings, action.kind)) return reply(403, { error: "Esa acción está desactivada en la configuración." });
    try { await execute(createClient(), auth.gymId, action); }
    catch (e: any) {
      const m = String(e?.message);
      console.error("assistant_agent_write_failure", m.slice(0, 40));
      if (m === "exists") return reply(409, { error: "Eso ya existe en el sistema. No se guardó nada." });
      if (m === "is_member") return reply(409, { error: "Ese celular ya es de un socio. No se guardó nada." });
      return reply(502, { error: "No se pudo guardar en el sistema. No se guardó nada." });
    }
    return reply(200, { ok: true, done: summarize(action) });
  }
  return reply(400, { error: "Solicitud inválida." });
}
