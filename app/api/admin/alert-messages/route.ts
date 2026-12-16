import { NextResponse } from "next/server";
import { z } from "zod";
import { authorizeGymRequest } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase-server";
import { ALERTS, templateError } from "@/lib/alert-messages";

export const dynamic = "force-dynamic";
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
export async function GET(request: Request) {
  const gymId = new URL(request.url).searchParams.get("gymId") ?? "";
  const auth = await authorizeGymRequest(request, gymId);
  if (auth.error) return auth.error;
  const result = await createClient().from("gym_alert_templates").select("alert_id, message").eq("gym_id", gymId);
  if (result.error) return json({ error: "No se pudieron cargar las plantillas. Verificá que esté aplicada la migración de mensajes por alertas." }, 503);
  return json({ templates: result.data });
}
const schema = z.object({ gymId: z.string().min(1).max(200), alertId: z.string().refine((id) => ALERTS.some((a) => a.id === id)), message: z.string().trim().max(2000).refine((value) => !templateError(value)) });
export async function PUT(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Revisá la alerta y el mensaje (hasta 2000 caracteres y variables válidas)." }, 400);
  const { gymId, alertId, message } = parsed.data;
  const auth = await authorizeGymRequest(request, gymId);
  if (auth.error) return auth.error;
  const result = await createClient().from("gym_alert_templates").upsert({ gym_id: gymId, alert_id: alertId, message, updated_at: new Date().toISOString() }, { onConflict: "gym_id,alert_id" });
  return result.error ? json({ error: "No se pudo guardar la plantilla." }, 500) : json({ ok: true });
}
