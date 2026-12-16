import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase-server";
import { qrPaymentLookupSchema } from "@/lib/qr-payment";
import { createPaymentToken, lookupRateKey, readQRRequestBytes } from "@/lib/qr-payment-server";

export const dynamic = "force-dynamic";
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
export async function POST(request: Request, context: { params: Promise<{ gymId: string }> }) {
  try {
    const raw = (await readQRRequestBytes(request, 2048)).toString("utf8");
    const parsed = qrPaymentLookupSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return json({ error: "Ingresá una cédula válida." }, 400);
    const gymId = (await context.params).gymId;
    const result = await createClient().rpc("lookup_qr_payment_member", {
      p_gym: gymId, p_document: parsed.data.cedula, p_client_hash: lookupRateKey(request),
    });
    if (result.error) throw new Error("lookup");
    if (result.data.error) return json({ error: result.data.error }, result.data.limited ? 429 : 404);
    const member = result.data;
    return json({ member: { name: member.name, balance: Number(member.balance), plan: member.plan, end_date: member.end_date, pending: member.pending },
      token: createPaymentToken(gymId, member.id, member.fingerprint) });
  } catch { return json({ error: "No pudimos consultar tus datos. Intentá nuevamente o consultá en recepción." }, 503); }
}
