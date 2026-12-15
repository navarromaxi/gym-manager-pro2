import { NextResponse } from "next/server";
import { z } from "zod";
import { authorizeGymRequest } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase-server";
import { configSchema, localToday, RECEIPTS_BUCKET } from "@/lib/qr-enrollment";

export const dynamic = "force-dynamic";
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
});
const reviewSchema = z.object({
  gymId: z.string().min(1), id: z.string().uuid(), action: z.enum(["approve", "reject"]),
  start_date: dateSchema, payment_date: dateSchema,
  note: z.string().trim().max(1000).default(""), confirmed: z.boolean(),
}).refine((data) => data.action !== "approve" || data.confirmed, { message: "Confirmá que verificaste el pago." })
  .refine((data) => data.action !== "reject" || data.note.length > 0, { message: "Indicá el motivo del rechazo." });

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const gymId = params.get("gymId") ?? "";
  const auth = await authorizeGymRequest(request, gymId);
  if (auth.error) return auth.error;
  const db = createClient();
  const receiptId = params.get("receiptId");
  if (receiptId) {
    const row = await db.from("qr_enrollments").select("receipt_path").eq("gym_id", gymId).eq("id", receiptId).maybeSingle();
    if (row.error || !row.data?.receipt_path) return json({ error: "No se encontró el comprobante." }, 404);
    const signed = await db.storage.from(RECEIPTS_BUCKET).createSignedUrl(row.data.receipt_path, 300);
    if (signed.error) return json({ error: "No se pudo abrir el comprobante." }, 500);
    return json({ url: signed.data.signedUrl });
  }
  const status = params.get("status") ?? "pending";
  if (!["pending", "approved", "rejected"].includes(status)) return json({ error: "Estado inválido." }, 400);
  const offset = Math.max(0, Math.min(100000, Number(params.get("offset")) || 0));
  const [settings, requests] = await Promise.all([
    db.from("qr_enrollment_settings").select("enabled, transfer_instructions, plan_ids").eq("gym_id", gymId).maybeSingle(),
    db.from("qr_enrollments").select("id, name, cedula, email, phone, referral_source, plan_name, price, method, card_brand, card_installments, receipt_path, status, created_at, reviewed_at, review_note, member_id", { count: "exact" })
      .eq("gym_id", gymId).eq("status", status).order("created_at", { ascending: false }).order("id").range(offset, offset + 49),
  ]);
  if (settings.error || requests.error) return json({ error: "No se pudo cargar Administración. Verificá que se haya aplicado la migración de altas QR y la configuración del servidor." }, 503);
  return json({ settings: settings.data ?? { enabled: false, transfer_instructions: "", plan_ids: [] }, requests: requests.data, total: requests.count });
}

export async function PUT(request: Request) {
  const parsed = configSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Revisá la configuración." }, 400);
  const { gymId, ...settings } = parsed.data;
  const auth = await authorizeGymRequest(request, gymId);
  if (auth.error) return auth.error;
  const db = createClient();
  if (settings.enabled && !settings.plan_ids.length) return json({ error: "Elegí al menos un plan para habilitar las inscripciones." }, 400);
  if (settings.plan_ids.length) {
    const plans = await db.from("plans").select("id").eq("gym_id", gymId).eq("is_active", true).in("id", settings.plan_ids);
    if (plans.error || plans.data.length !== new Set(settings.plan_ids).size) return json({ error: "Seleccioná planes activos de este gimnasio." }, 400);
  }
  const result = await db.from("qr_enrollment_settings").upsert({ gym_id: gymId, ...settings });
  return result.error ? json({ error: "No se pudo guardar la configuración." }, 500) : json({ ok: true });
}

export async function POST(request: Request) {
  const parsed = reviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Revisá las fechas, confirmá el pago para aprobar o indicá un motivo para rechazar." }, 400);
  const data = parsed.data;
  if (data.action === "approve" && data.payment_date > localToday()) return json({ error: "La fecha de cobro no puede ser futura." }, 400);
  const auth = await authorizeGymRequest(request, data.gymId);
  if (auth.error) return auth.error;
  const result = await createClient().rpc("review_qr_enrollment", {
    p_gym_id: data.gymId, p_id: data.id, p_reviewer: auth.userId, p_action: data.action,
    p_start: data.start_date, p_payment_date: data.payment_date, p_note: data.note,
  });
  if (result.error) return json({ error: result.error.code === "P0001" ? result.error.message : "No se pudo procesar el alta. No se confirmó ningún cambio; intentá nuevamente." }, 409);
  return json(result.data);
}
