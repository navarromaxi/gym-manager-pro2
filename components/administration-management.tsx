"use client";

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import QRCode from "qrcode";
import dynamic from "next/dynamic";
import type { CustomPlan, Member, Payment, Plan } from "@/lib/supabase";
import { authenticatedFetch } from "@/lib/authenticated-fetch";
import { localToday, type Enrollment } from "@/lib/qr-enrollment";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";

type Settings = { enabled: boolean; transfer_instructions: string; plan_ids: string[] };
const AssistantAgentSettings = dynamic(() => import("@/components/assistant-agent-settings").then((m) => m.AssistantAgentSettings), { ssr: false });
const AlertMessageManagement = dynamic(() => import("@/components/alert-message-management").then((m) => m.AlertMessageManagement), { ssr: false });
const QRPaymentManagement = dynamic(() => import("@/components/qr-payment-management").then((m) => m.QRPaymentManagement), { ssr: false, loading: () => <p>Cargando pagos QR…</p> });
const input = "w-full rounded-md border border-slate-300 bg-white p-2 text-slate-950";
const money = (value: number) => new Intl.NumberFormat("es-UY", { style: "currency", currency: "UYU" }).format(value);

async function api(url: string, init?: RequestInit) {
  const response = await authenticatedFetch(url, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "No se pudo completar la operación.");
  return data;
}

export function AdministrationManagement({ gymId, gymName, plans, members, payments, customPlans, setMembers, setCustomPlans, onApproved }: {
  gymId: string; gymName: string; plans: Plan[]; members: Member[]; payments: Payment[]; customPlans: CustomPlan[]; setMembers: Dispatch<SetStateAction<Member[]>>; setCustomPlans: Dispatch<SetStateAction<CustomPlan[]>>; onApproved: () => Promise<void>;
}) {
  const [tab, setTab] = useState("enrollment");
  const [settings, setSettings] = useState<Settings | null>(null);
  const [savedSettings, setSavedSettings] = useState<Settings | null>(null);
  const [rows, setRows] = useState<Enrollment[]>([]);
  const [status, setStatus] = useState("pending");
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [link, setLink] = useState("");
  const [qr, setQR] = useState("");
  const [selected, setSelected] = useState<Enrollment | null>(null);
  const [startDate, setStartDate] = useState(localToday);
  const [paymentDate, setPaymentDate] = useState(localToday);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [receiptUrl, setReceiptUrl] = useState("");
  const endpoint = `/api/admin/qr-enrollments?gymId=${encodeURIComponent(gymId)}`;

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const data = await api(`${endpoint}&status=${status}&offset=${offset}`, { signal, cache: "no-store" });
      if (signal?.aborted) return;
      setSettings((current) => current ?? data.settings);
      setSavedSettings(data.settings);
      setRows(data.requests); setTotal(data.total);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "No se pudieron cargar las solicitudes.");
    } finally { if (!signal?.aborted) setLoading(false); }
  }, [endpoint, status, offset]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);
  useEffect(() => {
    let cancelled = false;
    const url = `${window.location.origin}/alta-socio/${encodeURIComponent(gymId)}`;
    setLink(url);
    QRCode.toDataURL(url, { width: 640, margin: 4, errorCorrectionLevel: "M" })
      .then((image) => { if (!cancelled) setQR(image); })
      .catch(() => { if (!cancelled) setError("No se pudo generar el QR. Podés usar el enlace de inscripción."); });
    return () => { cancelled = true; };
  }, [gymId]);

  async function saveSettings() {
    if (!settings) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const availableSettings = { ...settings, plan_ids: settings.plan_ids.filter((id) => plans.some((plan) => plan.id === id && plan.is_active)) };
      await api("/api/admin/qr-enrollments", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gymId, ...availableSettings }) });
      setSettings(availableSettings);
      setSavedSettings(availableSettings);
      setMessage("Configuración guardada.");
    } catch (err) { setError(err instanceof Error ? err.message : "No se pudo guardar."); }
    finally { setBusy(false); }
  }

  function openReview(row: Enrollment) {
    setSelected(row); setNote(""); setConfirmed(false); setReviewError(""); setReceiptUrl("");
    setStartDate(localToday()); setPaymentDate(localToday());
  }

  async function openReceipt(row: Enrollment) {
    setBusy(true); setReviewError("");
    try {
      const data = await api(`${endpoint}&receiptId=${row.id}`);
      setReceiptUrl(data.url);
    } catch (err) { setReviewError(err instanceof Error ? err.message : "No se pudo abrir el comprobante."); }
    finally { setBusy(false); }
  }

  async function review(action: "approve" | "reject") {
    if (!selected || busy) return;
    setBusy(true); setReviewError(""); setMessage("");
    try {
      const result = await api("/api/admin/qr-enrollments", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gymId, id: selected.id, action, start_date: startDate, payment_date: paymentDate, note, confirmed }),
      });
      setSelected(null);
      setMessage(result.status === "approved" ? "Solicitud aprobada: el socio y su pago ya fueron registrados." : "La solicitud quedó rechazada. No se creó ningún socio ni pago.");
      await load();
      if (result.status === "approved") {
        await onApproved();
        // Same integration used by the manual member creation flow.
        try {
          const sync = await authenticatedFetch("/api/facial-access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gymId, action: "sync_members", memberId: result.member_id }) });
          const payload = await sync.json().catch(() => null);
          if (sync.status !== 403 && (!sync.ok || payload?.failures?.length)) setMessage("Socio y pago registrados. La sincronización de acceso facial quedó pendiente.");
        } catch { setMessage("Socio y pago registrados. La sincronización de acceso facial quedó pendiente."); }
      }
    } catch (err) { setReviewError(err instanceof Error ? err.message : "No se pudo resolver la solicitud."); }
    finally { setBusy(false); }
  }

  return <section className="space-y-6">
    <div><h1 className="text-2xl font-bold">Administración</h1><p className="text-sm text-muted-foreground">Gestioná las solicitudes QR y los mensajes por alertas de tu gimnasio.</p></div>
    <div className="flex flex-wrap gap-2" role="tablist" aria-label="Administración">
      {[
        { id: "enrollment", label: "Alta nuevo socio QR" },
        { id: "payment", label: "Nuevo pago QR" },
        { id: "messages", label: "Mensajes por alertas" },
        { id: "assistant", label: "Asistente virtual" },
      ].map((item) => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
        onClick={() => setTab(item.id)}
        className={`rounded-lg border px-4 py-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 ${tab === item.id
          ? "border-blue-600 bg-blue-600 text-white shadow-sm hover:bg-blue-700"
          : "border-slate-300 bg-white text-slate-600 hover:bg-slate-100"}`}>
        {item.label}
      </button>)}
    </div>
    {tab === "assistant" ? <AssistantAgentSettings gymId={gymId} /> : tab === "messages" ? <AlertMessageManagement gymId={gymId} gymName={gymName} members={members} payments={payments} plans={plans} customPlans={customPlans} setMembers={setMembers} setCustomPlans={setCustomPlans} /> : tab === "payment" ? <QRPaymentManagement gymId={gymId} gymName={gymName} plans={plans} onApproved={onApproved} /> : <>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-4 text-red-800">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-emerald-50 p-4 text-emerald-900">{message}</p>}
      <div className="grid gap-6 lg:grid-cols-[1fr_1.5fr]">
        <Card><CardHeader><CardTitle>QR de inscripción</CardTitle></CardHeader><CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">{gymName} · Colocalo en el mostrador. Todas las solicitudes necesitan aprobación.</p>
          {savedSettings && <div role="status" className={`rounded-lg p-3 text-sm ${savedSettings.enabled ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-950"}`}>
            <p className="font-semibold">{savedSettings.enabled ? "Inscripciones por QR habilitadas" : "Inscripciones por QR deshabilitadas"}</p>
            {!savedSettings.enabled && <p className="mt-1">Para activar este QR, marcá “Habilitar inscripciones por QR”, seleccioná al menos un plan y pulsá “Guardar configuración”.</p>}
          </div>}
          {settings && savedSettings && JSON.stringify(settings) !== JSON.stringify(savedSettings) && <p role="status" className="text-sm text-amber-600">Tenés cambios sin guardar. El formulario seguirá usando la última configuración guardada.</p>}
          {qr && <img src={qr} width={240} height={240} alt={`QR de inscripción a ${gymName}`} className="mx-auto rounded-lg bg-white" />}
          <div className="flex flex-wrap gap-2">
            {qr && <Button asChild variant="outline"><a href={qr} download="alta-nuevo-socio-qr.png">Descargar QR</a></Button>}
            {link && <Button asChild variant="outline"><a href={link} target="_blank" rel="noreferrer">Abrir formulario</a></Button>}
            <Button variant="outline" onClick={async () => { try { await navigator.clipboard.writeText(link); setMessage("Enlace copiado."); } catch { setError("No se pudo copiar. Copiá el enlace que aparece debajo del QR."); } }}>Copiar enlace</Button>
          </div>
          <p className="break-all text-xs text-muted-foreground">{link}</p>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Configuración del formulario</CardTitle></CardHeader><CardContent>
          {settings ? <fieldset disabled={busy} className="space-y-4">
            <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={settings.enabled} onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })} />Habilitar inscripciones por QR</label>
            <div><p className="mb-2 text-sm font-medium">Planes disponibles para inscribirse</p><div className="max-h-44 space-y-2 overflow-y-auto rounded-md border p-3">
              {plans.filter((plan) => plan.is_active).map((plan) => <label key={plan.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={settings.plan_ids.includes(plan.id)} onChange={(e) => setSettings({ ...settings, plan_ids: e.target.checked ? [...settings.plan_ids, plan.id] : settings.plan_ids.filter((id) => id !== plan.id) })} />{plan.name} — {money(plan.price)}</label>)}
              {!plans.some((plan) => plan.is_active) && <p className="text-sm">Creá un plan activo para habilitar la inscripción.</p>}
            </div></div>
            <label className="block text-sm font-medium">Datos e instrucciones para transferir<textarea className={`${input} mt-1 min-h-28`} maxLength={2000} value={settings.transfer_instructions} onChange={(e) => setSettings({ ...settings, transfer_instructions: e.target.value })} placeholder="Banco, titular, cuenta, moneda y referencia a indicar…" /></label>
            <p className="text-xs text-muted-foreground">Si dejás este campo vacío, no se ofrecerá transferencia. El formulario registra el precio completo del plan; las cuotas de tarjeta se confirman en el POS.</p>
            <Button onClick={saveSettings} disabled={busy}>{busy ? "Procesando…" : "Guardar configuración"}</Button>
          </fieldset> : <p className="text-sm">{loading ? "Cargando configuración…" : "La configuración estará disponible cuando se complete la instalación."}</p>}
        </CardContent></Card>
      </div>
      <Card><CardHeader><div className="flex flex-wrap items-center justify-between gap-3"><CardTitle>Solicitudes ({total})</CardTitle><Button variant="outline" disabled={loading || busy} onClick={() => void load()}>Actualizar</Button></div></CardHeader><CardContent className="space-y-4">
        <label className="block max-w-xs text-sm font-medium">Estado de la solicitud<select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }} className={`${input} mt-1`}><option value="pending">Pendientes de aprobación</option><option value="approved">Aprobadas</option><option value="rejected">Rechazadas</option></select></label>
        {loading ? <p role="status">Cargando solicitudes…</p> : error ? <p>No se pudo actualizar la lista. Intentá nuevamente.</p> : rows.length === 0 ? <p className="py-6 text-center text-muted-foreground">No hay solicitudes en este estado.</p> : <div className="space-y-3">{rows.map((row) => <div key={row.id} className="flex flex-wrap items-center justify-between gap-4 rounded-xl border p-4">
          <div><p className="font-semibold">{row.name}</p><p className="text-sm text-muted-foreground">CI: {row.cedula} · {row.phone}</p><p className="text-sm">{row.plan_name} · {money(row.price)} · {row.method}</p><p className="text-xs text-muted-foreground">{new Date(row.created_at).toLocaleString("es-UY")} · {row.receipt_path ? "Con comprobante" : "Sin comprobante adjunto"}</p></div>
          <Button variant="outline" onClick={() => openReview(row)}>{row.status === "pending" ? "Revisar solicitud" : "Ver detalle"}</Button>
        </div>)}</div>}
        <div className="flex items-center justify-between gap-2"><Button variant="outline" disabled={!offset || loading} onClick={() => setOffset(Math.max(0, offset - 50))}>Anterior</Button><span className="text-sm">{total ? `${offset + 1}–${Math.min(offset + 50, total)} de ${total}` : "0 solicitudes"}</span><Button variant="outline" disabled={offset + 50 >= total || loading} onClick={() => setOffset(offset + 50)}>Siguiente</Button></div>
      </CardContent></Card>
    </>}
    <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open && !busy) setSelected(null); }}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl"><DialogHeader><DialogTitle>Revisar inscripción</DialogTitle><DialogDescription>Confirmá los datos y el cobro antes de crear el socio.</DialogDescription></DialogHeader>
      {selected && <div className="space-y-4">
        <div className="rounded-lg border p-4 text-sm"><p className="text-lg font-semibold">{selected.name}</p><p>Documento: {selected.cedula}</p><p>{selected.email} · {selected.phone}</p>{selected.referral_source && <p>Nos conoció por: {selected.referral_source}</p>}<p className="mt-3 font-semibold">{selected.plan_name} — {money(selected.price)}</p><p>{selected.method}{selected.card_brand ? ` · ${selected.card_brand}` : ""}{selected.card_installments ? ` · ${selected.card_installments} cuota(s)` : ""}</p></div>
        {selected.receipt_path ? <div className="space-y-2"><Button variant="outline" disabled={busy} onClick={() => openReceipt(selected)}>Preparar comprobante</Button>{receiptUrl && <a className="block text-sm text-blue-600 underline" href={receiptUrl} target="_blank" rel="noreferrer">Abrir comprobante (enlace válido por 5 minutos)</a>}</div> : <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Sin comprobante adjunto. Verificá la transferencia o realizá el cobro en recepción antes de aprobar.</p>}
        {reviewError && <p role="alert" className="text-sm text-red-600">{reviewError}</p>}
        {selected.status === "pending" ? <>
          <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">Inicio del plan<input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={input} /></label><label className="text-sm">Fecha de cobro<input type="date" max={localToday()} value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} className={input} /></label></div>
          <label className="block text-sm">Nota interna / motivo del rechazo<textarea maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className={`${input} mt-1`} /></label>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /><span>Verifiqué el pago de {money(selected.price)} mediante {selected.method} y los datos de esta solicitud. Confirmo el alta del socio.</span></label>
          <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" disabled={busy || !note.trim()} onClick={() => review("reject")}>Rechazar solicitud</Button><Button disabled={busy || !confirmed || !startDate || !paymentDate} onClick={() => review("approve")}>{busy ? "Procesando…" : "Aprobar y crear socio"}</Button></div>
          <p className="text-xs text-muted-foreground">Para rechazar, indicá el motivo en la nota interna. La aprobación registra el importe completo del plan como cobrado.</p>
        </> : <div className="text-sm"><p>Estado: {selected.status === "approved" ? "Aprobada" : "Rechazada"}</p>{selected.reviewed_at && <p>Revisada: {new Date(selected.reviewed_at).toLocaleString("es-UY")}</p>}<p>{selected.review_note}</p></div>}
      </div>}
    </DialogContent></Dialog>
  </section>;
}
