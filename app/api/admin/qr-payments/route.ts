import { NextResponse } from "next/server";
import { z } from "zod";
import { authorizeGymRequest } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase-server";
import { configSchema, localToday, RECEIPTS_BUCKET } from "@/lib/qr-enrollment";
import { qrPaymentDate } from "@/lib/qr-payment";

export const dynamic = "force-dynamic";
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
const reviewSchema = z.object({
  gymId: z.string().min(1), id: z.string().uuid(), action: z.enum(["approve", "reject"]),
  start_date: qrPaymentDate.nullable(), payment_date: qrPaymentDate, next_due: qrPaymentDate.nullable(),
  note: z.string().trim().max(1000).default(""), confirmed: z.boolean(),
}).refine((data) => data.action === "approve" ? data.confirmed : data.note.length > 0);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const gymId = params.get("gymId") ?? "";
  const auth = await authorizeGymRequest(request, gymId);
  if (auth.error) return auth.error;
  const db = createClient();
  const receiptId = params.get("receiptId");
  if (receiptId) {
    const row = await db.from("qr_payment_requests").select("receipt_path").eq("gym_id", gymId).eq("id", receiptId).maybeSingle();
    if (row.error || !row.data?.receipt_path) return json({ error: "No se encontró el comprobante." }, 404);
    const signed = await db.storage.from(RECEIPTS_BUCKET).createSignedUrl(row.data.receipt_path, 300);
    return signed.error ? json({ error: "No se pudo abrir el comprobante." }, 500) : json({ url: signed.data.signedUrl });
  }
  const status = params.get("status") ?? "pending";
  if (!["pending", "approved", "rejected"].includes(status)) return json({ error: "Estado inválido." }, 400);
  const offset = Math.max(0, Math.min(100000, Math.floor(Number(params.get("offset")) || 0)));
  const [settings, requests] = await Promise.all([
    db.from("qr_payment_settings").select("enabled, transfer_instructions, plan_ids").eq("gym_id", gymId).maybeSingle(),
    db.from("qr_payment_requests").select("id, member_id, member_name, cedula, kind, plan_name, plan_id, previous_plan, previous_end, balance_before, plan_price, amount, remaining_balance, method, card_brand, card_installments, receipt_path, status, created_at, reviewed_at, review_note, start_date, payment_date, next_due", { count: "exact" })
      .eq("gym_id", gymId).eq("status", status).order("created_at", { ascending: false }).order("id").range(offset, offset + 49),
  ]);
  if (settings.error || requests.error) return json({ error: "No se pudieron cargar los pagos QR. Verificá que se haya aplicado la migración de pagos QR." }, 503);
  return json({ settings: settings.data ?? { enabled: false, transfer_instructions: "", plan_ids: [] }, requests: requests.data, total: requests.count });
}
export async function PUT(request: Request) {
  const parsed = configSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Revisá la configuración." }, 400);
  const { gymId, ...settings } = parsed.data;
  const auth = await authorizeGymRequest(request, gymId);
  if (auth.error) return auth.error;
  const db = createClient();
  if (settings.plan_ids.length) {
    const plans = await db.from("plans").select("id").eq("gym_id", gymId).eq("is_active", true).in("id", settings.plan_ids);
    if (plans.error || plans.data.length !== new Set(settings.plan_ids).size) return json({ error: "Seleccioná planes activos del gimnasio." }, 400);
  }
  const result = await db.from("qr_payment_settings").upsert({ gym_id: gymId, ...settings });
  return result.error ? json({ error: "No se pudo guardar la configuración." }, 500) : json({ ok: true });
}
export async function POST(request: Request) {
  const parsed = reviewSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Revisá las fechas y confirmá el cobro para aprobar, o indicá el motivo para rechazar." }, 400);
  const data = parsed.data;
  const auth = await authorizeGymRequest(request, data.gymId);
  if (auth.error) return auth.error;
  if (data.action === "approve" && data.payment_date > localToday()) return json({ error: "La fecha de cobro no puede ser futura." }, 400);
  const result = await createClient().rpc("review_qr_payment", { p_gym: data.gymId, p_id: data.id, p_reviewer: auth.userId,
    p_action: data.action, p_start: data.start_date, p_paid: data.payment_date, p_due: data.next_due, p_note: data.note });
  return result.error ? json({ error: result.error.code === "P0001" ? result.error.message : "No se pudo aprobar el pago. Intentá nuevamente." }, 409) : json(result.data);
}
