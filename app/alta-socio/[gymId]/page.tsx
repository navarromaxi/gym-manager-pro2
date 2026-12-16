"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "next/navigation";
import { CARD_BRANDS, PAYMENT_METHODS } from "@/features/members/member-form";
import { MAX_RECEIPT_BYTES } from "@/lib/qr-enrollment";

type Config = {
  enabled: boolean;
  gym: { name: string; logo_url: string | null };
  plans: { id: string; name: string; price: number; duration: number; duration_type: string }[];
  transfer_instructions: string;
};
const field = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-slate-950 focus:outline-none focus:ring-2 focus:ring-teal-600";
const money = (amount: number) => new Intl.NumberFormat("es-UY", { style: "currency", currency: "UYU" }).format(amount);

export default function NewMemberQRPage() {
  const { gymId } = useParams<{ gymId: string }>();
  const [config, setConfig] = useState<Config | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState(false);
  const [method, setMethod] = useState("Efectivo");
  const [planId, setPlanId] = useState("");
  const requestId = useRef("");
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setConfig(null);
    setError("");
    fetch(`/api/qr-enrollment/${encodeURIComponent(gymId)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        setConfig(data);
      }).catch((err) => { if (err.name !== "AbortError") setError(err.message || "No se pudo cargar el formulario."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [gymId]);
  const selectedPlan = config?.plans.find((plan) => plan.id === planId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError("");
    const fields = new FormData(event.currentTarget);
    const file = fields.get("receipt");
    if (file instanceof File && file.size > MAX_RECEIPT_BYTES) { setError("El comprobante debe pesar como máximo 4 MB."); return; }
    setBusy(true);
    try {
      requestId.current ||= crypto.randomUUID();
      const body = new FormData();
      body.set("data", JSON.stringify({
        id: requestId.current, name: fields.get("name"), cedula: fields.get("cedula"),
        email: fields.get("email"), phone: fields.get("phone"), referral_source: fields.get("referral_source"),
        plan_id: planId, method, card_brand: fields.get("card_brand") || "",
        card_installments: fields.get("card_installments") || 1,
        consent: fields.get("consent") === "on", website: fields.get("website") || "",
      }));
      if (method === "Transferencia" && file instanceof File && file.size) body.set("receipt", file);
      const response = await fetch(`/api/qr-enrollment/${encodeURIComponent(gymId)}`, { method: "POST", body });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setSuccess(true);
    } catch (err) { setError(err instanceof Error ? err.message : "No se pudo enviar la inscripción. Intentá nuevamente."); }
    finally { setBusy(false); }
  }

  return <main className="min-h-screen bg-slate-100 px-4 py-8 text-slate-950">
    <div className="mx-auto max-w-xl overflow-hidden rounded-2xl bg-white shadow-lg">
      <header className="bg-gradient-to-r from-teal-700 to-cyan-700 p-6 text-white">
        {config?.gym.logo_url && <img src={config.gym.logo_url} alt="Logo del gimnasio" className="mb-3 h-16 w-16 rounded-xl bg-white object-contain" />}
        <p className="text-sm text-teal-100">{config?.gym.name || "Inscripción al gimnasio"}</p>
        <h1 className="mt-1 text-2xl font-bold">{config?.gym.name ? `¡Sumate a ${config.gym.name}!` : "Inscripción de nuevo socio"}</h1>
        {config?.enabled && <p className="mt-2 text-sm">Completá tus datos. Recepción revisará tu inscripción y confirmará el pago para darte de alta.</p>}
      </header>
      <div className="p-6">
        {loading && <p role="status">Cargando formulario…</p>}
        {error && <p role="alert" className="mb-4 rounded-lg bg-red-50 p-3 text-red-800">{error}</p>}
        {config && !config.enabled && <div role="status" className="rounded-xl bg-amber-50 p-4 text-amber-950">
          <h2 className="font-semibold">Inscripciones por QR no disponibles</h2>
          <p className="mt-2 text-sm">Las inscripciones por QR de {config.gym.name} no están habilitadas en este momento. Consultá en recepción para realizar tu alta.</p>
        </div>}
        {success ? <div role="status" className="space-y-3 rounded-xl bg-teal-50 p-5 text-teal-950">
          <h2 className="text-xl font-semibold">¡Recibimos tu inscripción!</h2>
          <p>Tu alta está pendiente de aprobación. Acercate a recepción para confirmar el pago y finalizar el registro.</p>
          <p className="text-sm">Si elegiste tarjeta o efectivo, el cobro se realiza en el mostrador. No necesitás volver a enviar el formulario.</p>
        </div> : config?.enabled && !loading && <form onSubmit={submit} className="space-y-5">
          <fieldset disabled={busy} className="space-y-5">
            <legend className="mb-3 text-lg font-semibold">Tus datos</legend>
            <label className="block text-sm font-medium">Nombre y apellido<input name="name" autoComplete="name" required minLength={3} maxLength={150} className={field} /></label>
            <label className="block text-sm font-medium">Cédula / documento<input name="cedula" required minLength={5} maxLength={30} className={field} /></label>
            <label className="block text-sm font-medium">Teléfono<input name="phone" type="tel" autoComplete="tel" required minLength={6} maxLength={40} className={field} /></label>
            <label className="block text-sm font-medium">Email<input name="email" type="email" autoComplete="email" required maxLength={200} className={field} /></label>
            <label className="block text-sm font-medium">¿Cómo nos conociste? (opcional)<input name="referral_source" maxLength={150} className={field} /></label>
            <div className="hidden" aria-hidden="true"><label>Website<input name="website" tabIndex={-1} autoComplete="off" /></label></div>
            <label className="block text-sm font-medium">Elegí tu plan<select required value={planId} onChange={(e) => setPlanId(e.target.value)} className={field}>
              <option value="">Seleccioná un plan</option>
              {config.plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} — {money(plan.price)}</option>)}
            </select></label>
            {!config.plans.length && <p className="text-sm text-amber-800">No hay planes disponibles para inscribirse. Consultá en recepción.</p>}
            {selectedPlan && <p className="rounded-lg bg-slate-100 p-3 text-sm">Total del plan: <strong>{money(selectedPlan.price)}</strong>. Duración: {selectedPlan.duration} {({ days: "días", months: "meses", years: "años" } as Record<string, string>)[selectedPlan.duration_type]}. La fecha de inicio se confirma en recepción.</p>}
            <label className="block text-sm font-medium">Forma de pago<select value={method} onChange={(e) => setMethod(e.target.value)} className={field}>
              {PAYMENT_METHODS.filter((item) => item !== "Transferencia" || config.transfer_instructions.trim()).map((item) => <option key={item}>{item}</option>)}
            </select></label>
            {method.startsWith("Tarjeta") && <div className="space-y-3 rounded-xl bg-slate-50 p-4">
              <p className="text-sm">Pagás con el POS en recepción. No ingreses números ni códigos de seguridad de tu tarjeta.</p>
              <label className="block text-sm font-medium">Marca de tarjeta<select name="card_brand" required className={field}><option value="">Seleccioná la marca</option>{CARD_BRANDS.map((brand) => <option key={brand}>{brand}</option>)}</select></label>
              {method === "Tarjeta de Crédito" && <label className="block text-sm font-medium">Cuotas solicitadas<input type="number" name="card_installments" min={1} max={24} defaultValue={1} required className={field} /><span className="mt-1 block text-xs text-slate-600">Sujetas a confirmación en el POS. El importe corresponde al total del plan.</span></label>}
            </div>}
            {method === "Transferencia" && <div className="space-y-3 rounded-xl bg-teal-50 p-4">
              <h2 className="font-semibold">Datos para transferir</h2>
              <p className="whitespace-pre-wrap text-sm">{config.transfer_instructions}</p>
              <label className="block text-sm font-medium">Comprobante (opcional)<input name="receipt" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="mt-2 block w-full text-sm" /></label>
              <p className="text-xs">Foto JPG, PNG, WebP o PDF de hasta 4 MB. Si no lo adjuntás, deberás mostrarlo en recepción. El gimnasio verificará el pago antes de aprobarte.</p>
            </div>}
            <label className="flex items-start gap-3 text-sm"><input type="checkbox" name="consent" required className="mt-1" /><span>Confirmo que mis datos son correctos y autorizo al gimnasio a usarlos para gestionar mi inscripción y revisar el comprobante adjunto.</span></label>
            <button type="submit" disabled={busy || !config.plans.length} className="w-full rounded-lg bg-teal-700 px-4 py-3 font-semibold text-white hover:bg-teal-800 disabled:opacity-50">{busy ? "Enviando…" : "Aceptar y enviar inscripción"}</button>
          </fieldset>
        </form>}
      </div>
    </div>
  </main>;
}
