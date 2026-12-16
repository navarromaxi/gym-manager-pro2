import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase-server";
import { MAX_RECEIPT_BYTES, RECEIPTS_BUCKET, validReceiptSignature } from "@/lib/qr-enrollment";
import { qrPaymentSchema } from "@/lib/qr-payment";
import { getPublicPaymentConfig, readPaymentForm, readPaymentToken } from "@/lib/qr-payment-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ gymId: string }> };
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(_request: Request, context: Context) {
  try {
    const config = await getPublicPaymentConfig((await context.params).gymId);
    return config ? json(config) : json({ error: "No encontramos este gimnasio." }, 404);
  } catch { return json({ error: "No se pudo cargar el formulario de pagos. Consultá en recepción." }, 503); }
}

export async function POST(request: Request, context: Context) {
  const db = createClient();
  let path: string | null = null;
  let saved = false;
  try {
    if (Number(request.headers.get("content-length")) > MAX_RECEIPT_BYTES + 65536) return json({ error: "El comprobante supera los 4 MB." }, 413);
    const gymId = (await context.params).gymId;
    const config = await getPublicPaymentConfig(gymId);
    if (!config?.enabled) return json({ error: "Los pagos por QR no están habilitados." }, 403);
    const form = await readPaymentForm(request);
    const parsed = qrPaymentSchema.safeParse(JSON.parse(String(form.get("data") ?? "{}")));
    if (!parsed.success) return json({ error: "Revisá el plan, el importe y la forma de pago." }, 400);
    const data = parsed.data;
    const identity = readPaymentToken(data.token, gymId);
    if (!identity) return json({ error: "La consulta venció. Volvé a ingresar tu cédula para continuar." }, 401);
    if (data.kind === "new_plan" && !config.plans.some((p) => p.id === data.plan_id)) return json({ error: "El plan no está disponible." }, 400);
    if (data.method === "Transferencia" && !config.transfer_instructions.trim()) return json({ error: "Las transferencias no están habilitadas." }, 400);
    const file = form.get("receipt");
    if (data.method === "Transferencia" && (!(file instanceof File) || file.size === 0)) {
      return json({ error: "Adjuntá el comprobante de transferencia para enviar el pago." }, 400);
    }
    if (file instanceof File && file.size) {
      if (data.method !== "Transferencia") return json({ error: "Solo se adjuntan comprobantes para transferencias." }, 400);
      if (file.size > MAX_RECEIPT_BYTES) return json({ error: "El comprobante supera los 4 MB." }, 413);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!validReceiptSignature(bytes, file.type)) return json({ error: "Adjuntá un JPG, PNG, WebP o PDF válido." }, 400);
      const ext: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
      path = `payments/${encodeURIComponent(gymId)}/${data.id}/${randomUUID()}.${ext[file.type]}`;
      const upload = await db.storage.from(RECEIPTS_BUCKET).upload(path, bytes, { contentType: file.type, upsert: false });
      if (upload.error) throw new Error("upload");
    }
    const result = await db.rpc("submit_qr_payment", { p_data: {
      id: data.id, gym_id: gymId, member_id: identity.member, fingerprint: identity.fingerprint,
      kind: data.kind, plan_id: data.kind === "new_plan" ? data.plan_id : null, quoted_plan_price: data.quoted_plan_price, amount: data.amount,
      method: data.method, card_brand: data.method.startsWith("Tarjeta") ? data.card_brand : null,
      card_installments: data.method === "Tarjeta de Crédito" ? data.card_installments : null, receipt_path: path,
    } });
    if (result.error) {
      if (result.error.code === "P0001") return json({ error: result.error.message }, 409);
      throw new Error("submit");
    }
    saved = true;
    if (path) {
      const existing = await db.from("qr_payment_requests").select("receipt_path").eq("id", data.id).eq("gym_id", gymId).single();
      if (!existing.error && existing.data.receipt_path !== path) await db.storage.from(RECEIPTS_BUCKET).remove([path]);
    }
    return json({ ok: true }, 201);
  } catch (err) {
    if (err instanceof Error && err.message.includes("4 MB")) return json({ error: err.message }, 413);
    return json({ error: "No pudimos enviar el pago. Intentá nuevamente o consultá en recepción." }, 500);
  } finally {
    if (path && !saved) {
      const referenced = await db.from("qr_payment_requests").select("id").eq("receipt_path", path).limit(1);
      if (!referenced.error && referenced.data?.length === 0) await db.storage.from(RECEIPTS_BUCKET).remove([path]);
    }
  }
}
