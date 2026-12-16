import { createHmac, timingSafeEqual } from "node:crypto";
import { createClient } from "@/lib/supabase-server";
import { MAX_RECEIPT_BYTES } from "@/lib/qr-enrollment";

type LookupToken = { gym: string; member: string; fingerprint: string; expires: number };
function signature(value: string) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Falta la configuración del servidor.");
  return createHmac("sha256", key).update(`qr-payment:${value}`).digest();
}
export function createPaymentToken(gym: string, member: string, fingerprint: string) {
  const body = Buffer.from(JSON.stringify({ gym, member, fingerprint, expires: Date.now() + 30 * 60 * 1000 })).toString("base64url");
  return `${body}.${signature(body).toString("base64url")}`;
}
export function readPaymentToken(token: string, gym: string): LookupToken | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const expected = signature(parts[0]);
    const supplied = Buffer.from(parts[1], "base64url");
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return null;
    const value = JSON.parse(Buffer.from(parts[0], "base64url").toString()) as LookupToken;
    if (value.gym !== gym || !value.member || !value.fingerprint || !Number.isFinite(value.expires) || value.expires <= Date.now()) return null;
    return value;
  } catch { return null; }
}
export function lookupRateKey(request: Request) {
  const ip = request.headers.get("x-vercel-forwarded-for") || request.headers.get("x-forwarded-for") || "unknown";
  return signature(`lookup:${ip.split(",")[0].trim()}`).toString("hex");
}
export async function readQRRequestBytes(request: Request, limit: number) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Formulario vacío.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) { await reader.cancel(); throw new Error(limit > MAX_RECEIPT_BYTES ? "El comprobante supera los 4 MB." : "La solicitud es demasiado grande."); }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
export async function readPaymentForm(request: Request) {
  const bytes = await readQRRequestBytes(request, MAX_RECEIPT_BYTES + 65536);
  return new Response(bytes, { headers: { "Content-Type": request.headers.get("content-type") ?? "" } }).formData();
}
export async function getPublicPaymentConfig(gymId: string) {
  const db = createClient();
  const [gym, config] = await Promise.all([
    db.from("gyms").select("name, logo_url, subscription").eq("id", gymId).maybeSingle(),
    db.from("qr_payment_settings").select("enabled, plan_ids, transfer_instructions").eq("gym_id", gymId).maybeSingle(),
  ]);
  if (gym.error || config.error) throw new Error("No se pudo cargar la configuración de pagos QR.");
  if (!gym.data) return null;
  const publicGym = { name: gym.data.name, logo_url: gym.data.logo_url };
  if (!config.data?.enabled || !["active", "trial"].includes(gym.data.subscription)) {
    return { gym: publicGym, enabled: false, plans: [], transfer_instructions: "" };
  }
  const plans = await db.from("plans").select("id, name, price, duration, duration_type").eq("gym_id", gymId).eq("is_active", true).in("id", config.data.plan_ids).order("name");
  if (plans.error) throw new Error("No se pudieron cargar los planes.");
  return { gym: publicGym, enabled: true, plans: plans.data, transfer_instructions: config.data.transfer_instructions };
}
