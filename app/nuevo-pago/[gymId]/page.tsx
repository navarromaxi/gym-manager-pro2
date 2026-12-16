"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "next/navigation";
import { CARD_BRANDS, PAYMENT_METHODS } from "@/features/members/member-form";
import { MAX_RECEIPT_BYTES } from "@/lib/qr-enrollment";
import { paymentSummary } from "@/lib/qr-payment";

type Config = { gym: { name: string; logo_url: string | null }; enabled: boolean;
  plans: { id: string; name: string; price: number }[]; transfer_instructions: string };
type IdentifiedMember = { name: string; balance: number; plan: string | null; end_date: string | null; pending: boolean };
const input = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-slate-950 focus:outline-none focus:ring-2 focus:ring-teal-600";
const money = (value: number) => new Intl.NumberFormat("es-UY", { style: "currency", currency: "UYU" }).format(value);

export default function NewPaymentQRPage() {
  const { gymId } = useParams<{ gymId: string }>();
  const [config, setConfig] = useState<Config | null>(null);
  const [member, setMember] = useState<IdentifiedMember | null>(null);
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [kind, setKind] = useState("new_plan");
  const [planId, setPlanId] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("Efectivo");
  const requestId = useRef("");
  const endpoint = `/api/qr-payments/${encodeURIComponent(gymId)}`;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setConfig(null); setMember(null); setError(""); setSuccess(false);
    fetch(endpoint, { signal: controller.signal, cache: "no-store" }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setConfig(data);
    }).catch((err) => { if (err.name !== "AbortError") setError(err.message || "No se pudo cargar el formulario."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [endpoint]);

  async function identify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true); setError("");
    try {
      const response = await fetch(`${endpoint}/lookup`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cedula: form.get("cedula"), website: form.get("website") || "" }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setMember(data.member); setToken(data.token); setPlanId("");
      setKind(data.member.balance > 0 ? "balance" : "new_plan");
      setAmount(data.member.balance > 0 ? String(data.member.balance) : "");
      requestId.current = crypto.randomUUID();
    } catch (err) { setError(err instanceof Error ? err.message : "No pudimos consultar tus datos."); }
    finally { setBusy(false); }
  }

  const plan = config?.plans.find((item) => item.id === planId);
  const price = kind === "new_plan" ? Number(plan?.price || 0) : 0;
  const summary = paymentSummary(member?.balance || 0, price, Number(amount) || 0);
  const validAmount = Number(amount) > 0 && Number(amount) <= summary.total;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !member || member.pending || !validAmount) return;
    const fields = new FormData(event.currentTarget);
    const file = fields.get("receipt");
    if (method === "Transferencia" && (!(file instanceof File) || file.size === 0)) { setError("Adjuntá el comprobante de transferencia para enviar el pago."); return; }
    if (file instanceof File && file.size > MAX_RECEIPT_BYTES) { setError("El comprobante debe pesar como máximo 4 MB."); return; }
    setBusy(true); setError("");
    try {
      const body = new FormData();
      body.set("data", JSON.stringify({ id: requestId.current, token, kind, plan_id: kind === "new_plan" ? planId : "",
        amount: Number(amount), quoted_plan_price: price, method, card_brand: fields.get("card_brand") || "", card_installments: fields.get("card_installments") || 1,
        website: fields.get("website") || "" }));
      if (method === "Transferencia" && file instanceof File && file.size) body.set("receipt", file);
      const response = await fetch(endpoint, { method: "POST", body });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setSuccess(true);
    } catch (err) { setError(err instanceof Error ? err.message : "No se pudo enviar el pago."); }
    finally { setBusy(false); }
  }

  return <main className="min-h-screen bg-slate-100 px-4 py-8 text-slate-950"><div className="mx-auto max-w-xl overflow-hidden rounded-2xl bg-white shadow-lg">
    <header className="bg-gradient-to-r from-teal-700 to-cyan-700 p-6 text-white">
      {config?.gym.logo_url && <img src={config.gym.logo_url} alt="Logo del gimnasio" className="mb-3 h-16 w-16 rounded-xl bg-white object-contain" />}
      <p className="text-sm text-teal-100">{config?.gym.name || "Tu gimnasio"}</p><h1 className="mt-1 text-2xl font-bold">Registrá tu pago</h1>
      <p className="mt-2 text-sm">Enviá tu pago para que recepción lo revise y lo registre en tu cuenta.</p>
    </header>
    <div className="space-y-5 p-6">
      {loading && <p role="status">Cargando…</p>}
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
      {config && !config.enabled && <p role="status" className="rounded-lg bg-amber-50 p-4 text-amber-950">Los pagos por QR de {config.gym.name} no están habilitados. Consultá en recepción.</p>}
      {success ? <div role="status" className="space-y-3 rounded-xl bg-teal-50 p-5 text-teal-950"><h2 className="text-xl font-semibold">¡Recibimos tu solicitud, {member?.name}!</h2><p>El pago de {money(Number(amount))} está pendiente de revisión. Tu saldo y plan se actualizarán cuando recepción lo apruebe.</p><p className="text-sm">Si elegiste efectivo o tarjeta, acercate al mostrador para realizar el cobro. No necesitás volver a enviar el formulario.</p></div>
        : config?.enabled && <>
          {!member ? <form onSubmit={identify} className="space-y-4"><label className="block text-sm font-medium">Ingresá tu cédula<input name="cedula" required minLength={5} maxLength={30} autoComplete="off" className={input} disabled={busy} /></label>
            <div className="hidden" aria-hidden="true"><input name="website" tabIndex={-1} autoComplete="off" aria-label="Website" /></div>
            <button disabled={busy} className="w-full rounded-lg bg-teal-700 px-4 py-3 font-semibold text-white disabled:opacity-50">{busy ? "Buscando…" : "Continuar"}</button>
          </form> : <>
            <div className="space-y-2 rounded-xl bg-teal-50 p-4"><h2 className="text-xl font-semibold">¡Hola, {member.name}! Bienvenido/a.</h2>
              {member.plan && <p className="text-sm">Plan actual: {member.plan}</p>}
              <p>Saldo pendiente: <strong>{money(member.balance)}</strong></p>
              <button type="button" disabled={busy} className="text-sm text-teal-800 underline" onClick={() => { setMember(null); setToken(""); setError(""); }}>Volver a ingresar cédula</button>
            </div>
            {member.pending ? <p role="status" className="rounded-lg bg-amber-50 p-4 text-amber-950">Ya tenés una solicitud de pago pendiente de aprobación. Consultá en recepción antes de enviar otra.</p>
              : <form onSubmit={submit} className="space-y-5"><fieldset disabled={busy} className="space-y-5">
                <label className="block text-sm font-medium">¿Qué querés pagar?<select value={kind} onChange={(e) => { setKind(e.target.value); setAmount(String(member.balance + (e.target.value === "new_plan" ? Number(plan?.price || 0) : 0))); }} className={input}>
                  <option value="new_plan">Renovar o cambiar de plan</option>{member.balance > 0 && <option value="balance">Solo mi saldo pendiente</option>}
                </select></label>
                {kind === "new_plan" && <label className="block text-sm font-medium">Elegí tu nuevo plan<select required value={planId} onChange={(e) => { setPlanId(e.target.value); setAmount(String(member.balance + Number(config.plans.find((item) => item.id === e.target.value)?.price || 0))); }} className={input}>
                  <option value="">Seleccioná un plan</option>{config.plans.map((item) => <option key={item.id} value={item.id}>{item.name} — {money(item.price)}</option>)}
                </select>{!config.plans.length && <span className="mt-1 block text-sm text-amber-800">No hay planes habilitados para renovar por QR. Consultá en recepción.</span>}</label>}
                <div className="space-y-2 rounded-xl bg-slate-100 p-4 text-sm"><p className="flex justify-between gap-3"><span>Saldo anterior</span><strong>{money(member.balance)}</strong></p>
                  {kind === "new_plan" && <p className="flex justify-between gap-3"><span>Nuevo plan</span><strong>{plan ? money(price) : "Elegí un plan"}</strong></p>}
                  <p className="flex justify-between gap-3 border-t pt-2"><span>Total a cubrir</span><strong>{money(summary.total)}</strong></p>
                </div>
                <label className="block text-sm font-medium">¿Cuánto vas a pagar?<input type="number" inputMode="decimal" min="0.01" max={summary.total} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required className={input} /></label>
                {validAmount && <p className="rounded-lg bg-teal-50 p-3 text-sm">Después de aprobar este pago, quedaría un saldo pendiente de <strong>{money(summary.remaining)}</strong>.</p>}
                {member.balance > 0 && kind === "new_plan" && <p className="text-xs text-slate-600">Tu pago cubre primero el saldo anterior y el resto se aplica al nuevo plan. Recepción confirmará la fecha de inicio y el vencimiento de cualquier saldo restante.</p>}
                {kind === "balance" && <p className="text-xs text-slate-600">Este pago reduce tu deuda. No renueva ni cambia la fecha de vencimiento de tu plan.</p>}
                <label className="block text-sm font-medium">Forma de pago<select value={method} onChange={(e) => setMethod(e.target.value)} className={input}>
                  {PAYMENT_METHODS.filter((item) => item !== "Transferencia" || config.transfer_instructions.trim()).map((item) => <option key={item}>{item}</option>)}
                </select></label>
                {method.startsWith("Tarjeta") && <div className="space-y-3 rounded-xl bg-slate-50 p-4"><p className="text-sm">El cobro se realiza con el POS en recepción. No ingreses números ni códigos de seguridad.</p>
                  <label className="block text-sm">Marca<select name="card_brand" required className={input}><option value="">Seleccioná la marca</option>{CARD_BRANDS.map((brand) => <option key={brand}>{brand}</option>)}</select></label>
                  {method === "Tarjeta de Crédito" && <label className="block text-sm">Cuotas solicitadas<input name="card_installments" type="number" min={1} max={24} defaultValue={1} required className={input} /><span className="text-xs">Se confirman en el POS. Indicá arriba el importe total del cobro, no el valor de una cuota.</span></label>}
                </div>}
                {method === "Transferencia" && <div className="space-y-3 rounded-xl bg-teal-50 p-4"><h3 className="font-semibold">Datos para transferir</h3><p className="whitespace-pre-wrap text-sm">{config.transfer_instructions}</p>
                  <label className="block text-sm">Comprobante (obligatorio)<input type="file" name="receipt" required accept="image/jpeg,image/png,image/webp,application/pdf" className="mt-2 block w-full text-sm" /></label>
                  <p className="text-xs">Adjuntá un JPG, PNG, WebP o PDF de hasta 4 MB para enviar tu pago.</p></div>}
                <div className="hidden" aria-hidden="true"><input name="website" tabIndex={-1} autoComplete="off" aria-label="Website" /></div>
                <button disabled={busy || !validAmount || (kind === "new_plan" && !plan)} className="w-full rounded-lg bg-teal-700 px-4 py-3 font-semibold text-white disabled:opacity-50">{busy ? "Enviando…" : "Enviar pago para revisión"}</button>
              </fieldset></form>}
          </>}
        </>}
    </div>
  </div></main>;
}
