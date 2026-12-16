import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase-server";
import { enrollmentSchema, MAX_RECEIPT_BYTES, RECEIPTS_BUCKET, validReceiptSignature } from "@/lib/qr-enrollment";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ gymId: string }> };
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

async function readForm(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("empty-body");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RECEIPT_BYTES + 65536) {
      await reader.cancel();
      throw new Error("body-too-large");
    }
    chunks.push(value);
  }
  return new Response(Buffer.concat(chunks), { headers: { "Content-Type": request.headers.get("content-type") ?? "" } }).formData();
}

async function getPublicConfig(gymId: string) {
  const db = createClient();
  const [settings, gym] = await Promise.all([
    db.from("qr_enrollment_settings").select("enabled, transfer_instructions, plan_ids").eq("gym_id", gymId).maybeSingle(),
    db.from("gyms").select("name, logo_url, subscription").eq("id", gymId).maybeSingle(),
  ]);
  if (settings.error || gym.error) throw new Error("No se pudo consultar la inscripción.");
  if (!gym.data) return null;
  const publicGym = { name: gym.data.name, logo_url: gym.data.logo_url };
  if (!settings.data?.enabled || !["active", "trial"].includes(gym.data.subscription)) {
    return { gym: publicGym, enabled: false, plans: [], transfer_instructions: "" };
  }
  const plans = await db.from("plans").select("id, name, price, duration, duration_type")
    .eq("gym_id", gymId).eq("is_active", true).in("id", settings.data.plan_ids).order("name");
  if (plans.error) throw new Error("No se pudieron cargar los planes.");
  return { gym: publicGym, enabled: true, plans: plans.data,
    transfer_instructions: settings.data.transfer_instructions };
}

export async function GET(_request: Request, context: Context) {
  try {
    const config = await getPublicConfig((await context.params).gymId);
    return config ? json(config) : json({ error: "No encontramos este gimnasio. Consultá en recepción." }, 404);
  } catch {
    return json({ error: "No se pudo cargar el formulario. Intentá nuevamente más tarde." }, 503);
  }
}

export async function POST(request: Request, context: Context) {
  const db = createClient();
  let storagePath: string | null = null;
  let saved = false;
  try {
    if (Number(request.headers.get("content-length")) > MAX_RECEIPT_BYTES + 65536) {
      return json({ error: "El archivo es demasiado grande. Máximo 4 MB." }, 413);
    }
    const gymId = (await context.params).gymId;
    const config = await getPublicConfig(gymId);
    if (!config?.enabled) return json({ error: "La inscripción no está habilitada." }, 404);
    const form = await readForm(request);
    const parsed = enrollmentSchema.safeParse(JSON.parse(String(form.get("data") ?? "{}")));
    if (!parsed.success) return json({ error: "Revisá tus datos, el plan y la forma de pago." }, 400);
    const data = parsed.data;
    if (!config.plans.some((plan) => plan.id === data.plan_id)) return json({ error: "El plan no está disponible." }, 400);
    if (data.method === "Transferencia" && !config.transfer_instructions.trim()) {
      return json({ error: "Las transferencias no están habilitadas. Elegí otra forma de pago." }, 400);
    }
    const file = form.get("receipt");
    if (file instanceof File && file.size > 0) {
      if (data.method !== "Transferencia") return json({ error: "Solo se adjuntan comprobantes para transferencias." }, 400);
      if (file.size > MAX_RECEIPT_BYTES) return json({ error: "El comprobante debe pesar como máximo 4 MB." }, 413);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!validReceiptSignature(bytes, file.type)) return json({ error: "Adjuntá una imagen JPG, PNG, WebP o un PDF válido." }, 400);
      const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
      storagePath = `${encodeURIComponent(gymId)}/${data.id}/${randomUUID()}.${extensions[file.type]}`;
      const upload = await db.storage.from(RECEIPTS_BUCKET).upload(storagePath, bytes, { contentType: file.type, upsert: false });
      if (upload.error) throw new Error("receipt-upload");
    }
    const result = await db.rpc("submit_qr_enrollment", { p_data: {
      ...data, gym_id: gymId, receipt_path: storagePath,
      card_brand: data.method.startsWith("Tarjeta") ? data.card_brand : null,
      card_installments: data.method === "Tarjeta de Crédito" ? data.card_installments : null,
    } });
    if (result.error) {
      if (result.error.code === "P0001") return json({ error: result.error.message }, 409);
      throw new Error("submission-failed");
    }
    saved = true;
    // A retry may have uploaded a new file while the original request already succeeded.
    if (storagePath) {
      const existing = await db.from("qr_enrollments").select("receipt_path").eq("id", data.id).eq("gym_id", gymId).single();
      if (!existing.error && existing.data.receipt_path !== storagePath) await db.storage.from(RECEIPTS_BUCKET).remove([storagePath]);
    }
    return json({ ok: true, message: "Recibimos tu inscripción. Recepción debe confirmar el pago y aprobar el alta." }, 201);
  } catch (err) {
    if (err instanceof Error && err.message === "body-too-large") return json({ error: "El comprobante debe pesar como máximo 4 MB." }, 413);
    return json({ error: "No pudimos enviar la inscripción. Revisá el archivo e intentá nuevamente." }, 500);
  } finally {
    if (storagePath && !saved) {
      // A timeout can happen after the DB committed. Never delete a referenced receipt.
      const referenced = await db.from("qr_enrollments").select("id").eq("receipt_path", storagePath).limit(1);
      if (!referenced.error && referenced.data?.length === 0) await db.storage.from(RECEIPTS_BUCKET).remove([storagePath]);
    }
  }
}
