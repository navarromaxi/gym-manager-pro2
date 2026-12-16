"use client";

import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import type { Plan } from "@/lib/supabase";
import { authenticatedFetch } from "@/lib/authenticated-fetch";
import { localToday } from "@/lib/qr-enrollment";
import { paymentSummary, type QRPaymentRequest } from "@/lib/qr-payment";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";

type Settings = { enabled: boolean; transfer_instructions: string; plan_ids: string[] };
const input = "w-full rounded-md border border-slate-300 bg-white p-2 text-slate-950";
const money = (value: number) => new Intl.NumberFormat("es-UY", { style: "currency", currency: "UYU" }).format(value);
async function api(url: string, init?: RequestInit) {
  const response = await authenticatedFetch(url, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "No se pudo completar la operación.");
  return data;
}

export function QRPaymentManagement({ gymId, gymName, plans, onApproved }: {
  gymId: string; gymName: string; plans: Plan[]; onApproved: () => Promise<void>;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [savedSettings, setSavedSettings] = useState<Settings | null>(null);
  const [rows, setRows] = useState<QRPaymentRequest[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState("pending");
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [link, setLink] = useState("");
  const [qr, setQR] = useState("");
  const [selected, setSelected] = useState<QRPaymentRequest | null>(null);
  const [startDate, setStartDate] = useState(localToday);
  const [paymentDate, setPaymentDate] = useState(localToday);
  const [nextDue, setNextDue] = useState("");
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [receiptUrl, setReceiptUrl] = useState("");
  const endpoint = `/api/admin/qr-payments?gymId=${encodeURIComponent(gymId)}`;
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError("");
    try {
      const data = await api(`${endpoint}&status=${status}&offset=${offset}`, { signal, cache: "no-store" });
      if (signal?.aborted) return;
      setSettings((current) => current ?? data.settings); setSavedSettings(data.settings);
      setRows(data.requests); setTotal(data.total);
    } catch (err) { if (!signal?.aborted) setError(err instanceof Error ? err.message : "No se pudieron cargar los pagos."); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, [endpoint, status, offset]);
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load]);
  useEffect(() => {
    let cancelled = false;
    const url = `${window.location.origin}/nuevo-pago/${encodeURIComponent(gymId)}`;
    setLink(url);
    QRCode.toDataURL(url, { width: 640, margin: 4, errorCorrectionLevel: "M" }).then((image) => { if (!cancelled) setQR(image); })
      .catch(() => { if (!cancelled) setError("No se pudo generar el QR. Podés usar el enlace."); });
    return () => { cancelled = true; };
  }, [gymId]);

  async function save() {
    if (!settings || busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const value = { ...settings, plan_ids: settings.plan_ids.filter((id) => plans.some((p) => p.id === id && p.is_active)) };
      await api("/api/admin/qr-payments", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gymId, ...value }) });
      setSettings(value); setSavedSettings(value); setMessage("Configuración de pagos QR guardada.");
    } catch (err) { setError(err instanceof Error ? err.message : "No se pudo guardar."); }
    finally { setBusy(false); }
  }
  function openReview(row: QRPaymentRequest) {
    setSelected(row); setReviewError(""); setReceiptUrl(""); setNote(""); setConfirmed(false); setNextDue("");
    const today = localToday();
    setPaymentDate(today);
    setStartDate(row.kind === "new_plan" && row.plan_name === row.previous_plan && row.previous_end && row.previous_end > today ? row.previous_end : today);
  }
  async function receipt() {
    if (!selected) return;
    setBusy(true); setReviewError("");
    try { setReceiptUrl((await api(`${endpoint}&receiptId=${selected.id}`)).url); }
    catch (err) { setReviewError(err instanceof Error ? err.message : "No se pudo abrir el comprobante."); }
    finally { setBusy(false); }
  }
  async function review(action: "approve" | "reject") {
    if (!selected || busy) return;
    setBusy(true); setReviewError(""); setMessage("");
    try {
      const result = await api("/api/admin/qr-payments", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        gymId, id: selected.id, action, start_date: selected.kind === "new_plan" ? startDate || null : null,
        payment_date: paymentDate, next_due: nextDue || null, note, confirmed,
      }) });
      setSelected(null);
      setMessage(result.status === "approved" ? "Pago aprobado. El saldo y el plan del socio quedaron actualizados." : "Solicitud rechazada. No se registró ningún pago ni se modificó la cuenta.");
      await load();
      if (result.status === "approved") {
        await onApproved();
        try {
          const response = await authenticatedFetch("/api/facial-access", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gymId, action: "sync_members", memberId: result.member_id }) });
          const payload = await response.json().catch(() => null);
          if (response.status !== 403 && (!response.ok || payload?.failures?.length)) setMessage("Pago aprobado. La sincronización de acceso facial quedó pendiente.");
        } catch { setMessage("Pago aprobado. La sincronización de acceso facial quedó pendiente."); }
      }
    } catch (err) { setReviewError(err instanceof Error ? err.message : "No se pudo procesar el pago."); }
    finally { setBusy(false); }
  }
  const split = selected ? paymentSummary(Number(selected.balance_before), Number(selected.plan_price), Number(selected.amount)) : null;

  return <div className="space-y-6">
    {error && <p role="alert" className="rounded-lg bg-red-50 p-4 text-red-800">{error}</p>}
    {message && <p role="status" className="rounded-lg bg-emerald-50 p-4 text-emerald-900">{message}</p>}
    <div className="grid gap-6 lg:grid-cols-[1fr_1.5fr]">
      <Card><CardHeader><CardTitle>QR para socios existentes</CardTitle></CardHeader><CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{gymName} · El socio ingresa su cédula y envía el pago para aprobación.</p>
        {savedSettings && <div role="status" className={`rounded-lg p-3 text-sm ${savedSettings.enabled ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-950"}`}>
          <p className="font-semibold">{savedSettings.enabled ? "Pagos por QR habilitados" : "Pagos por QR deshabilitados"}</p>
          {!savedSettings.enabled && <p className="mt-1">Marcá “Habilitar pagos por QR”, elegí los planes y guardá la configuración.</p>}
        </div>}
        {settings && savedSettings && JSON.stringify(settings) !== JSON.stringify(savedSettings) && <p className="text-sm text-amber-600">Tenés cambios sin guardar.</p>}
        {qr && <img src={qr} width={240} height={240} alt={`QR de pagos de ${gymName}`} className="mx-auto rounded-lg bg-white" />}
        <div className="flex flex-wrap gap-2">{qr && <Button asChild variant="outline"><a href={qr} download="nuevo-pago-qr.png">Descargar QR</a></Button>}
          {link && <Button asChild variant="outline"><a href={link} target="_blank" rel="noreferrer">Abrir formulario</a></Button>}
          <Button variant="outline" onClick={async () => { try { await navigator.clipboard.writeText(link); setMessage("Enlace copiado."); } catch { setError("Copiá el enlace que aparece debajo del QR."); } }}>Copiar enlace</Button>
        </div><p className="break-all text-xs text-muted-foreground">{link}</p>
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Configuración de pagos QR</CardTitle></CardHeader><CardContent>
        {settings ? <fieldset disabled={busy} className="space-y-4">
          <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={settings.enabled} onChange={(e) => setSettings({ ...settings, enabled: e.target.checked })} />Habilitar pagos por QR</label>
          <p className="text-sm">Planes disponibles para renovar o cambiar</p>
          <div className="max-h-44 space-y-2 overflow-y-auto rounded-md border p-3">{plans.filter((p) => p.is_active).map((p) => <label key={p.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={settings.plan_ids.includes(p.id)} onChange={(e) => setSettings({ ...settings, plan_ids: e.target.checked ? [...settings.plan_ids, p.id] : settings.plan_ids.filter((id) => id !== p.id) })} />{p.name} — {money(p.price)}</label>)}</div>
          <p className="text-xs text-muted-foreground">Si no seleccionás planes, los socios solo podrán enviar pagos de saldo pendiente.</p>
          <label className="block text-sm font-medium">Datos para transferir<textarea maxLength={2000} value={settings.transfer_instructions} onChange={(e) => setSettings({ ...settings, transfer_instructions: e.target.value })} placeholder="Banco, titular, cuenta, moneda y referencia…" className={`${input} mt-1 min-h-28`} /></label>
          <p className="text-xs text-muted-foreground">Si dejás este campo vacío, no se ofrecerá transferencia. La configuración es independiente del QR de altas.</p>
          <Button disabled={busy} onClick={save}>Guardar configuración</Button>
        </fieldset> : <p className="text-sm">{loading ? "Cargando…" : "Aplicá la migración de pagos QR para configurar esta sección."}</p>}
      </CardContent></Card>
    </div>
    <Card><CardHeader><div className="flex flex-wrap items-center justify-between gap-3"><CardTitle>Solicitudes de pago ({total})</CardTitle><Button variant="outline" disabled={busy || loading} onClick={() => void load()}>Actualizar</Button></div></CardHeader><CardContent className="space-y-4">
      <label className="block max-w-xs text-sm">Estado<select value={status} onChange={(e) => { setStatus(e.target.value); setOffset(0); }} className={`${input} mt-1`}><option value="pending">Pendientes de aprobación</option><option value="approved">Aprobadas</option><option value="rejected">Rechazadas</option></select></label>
      {loading ? <p role="status">Cargando solicitudes…</p> : error ? <p>No se pudo actualizar la lista.</p> : !rows.length ? <p className="py-6 text-center text-muted-foreground">No hay solicitudes en este estado.</p> : <div className="space-y-3">{rows.map((row) => <div key={row.id} className="flex flex-wrap items-center justify-between gap-4 rounded-xl border p-4"><div>
        <p className="font-semibold">{row.member_name} · CI: {row.cedula}</p><p className="text-sm">{row.kind === "new_plan" ? row.plan_name : "Pago de saldo pendiente"} · {money(row.amount)} · {row.method}</p>
        <p className="text-xs text-muted-foreground">{new Date(row.created_at).toLocaleString("es-UY")} · {row.receipt_path ? "Con comprobante" : "Sin comprobante adjunto"}</p>
      </div><Button variant="outline" onClick={() => openReview(row)}>{row.status === "pending" ? "Revisar pago" : "Ver detalle"}</Button></div>)}</div>}
      <div className="flex items-center justify-between gap-2"><Button variant="outline" disabled={!offset || loading} onClick={() => setOffset(Math.max(0, offset - 50))}>Anterior</Button><span className="text-sm">{total ? `${offset + 1}–${Math.min(offset + 50, total)} de ${total}` : "0 solicitudes"}</span><Button variant="outline" disabled={offset + 50 >= total || loading} onClick={() => setOffset(offset + 50)}>Siguiente</Button></div>
    </CardContent></Card>
    <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open && !busy) setSelected(null); }}><DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl"><DialogHeader><DialogTitle>Revisar pago de socio</DialogTitle><DialogDescription>Verificá el cobro, el saldo y las fechas antes de aprobar.</DialogDescription></DialogHeader>
      {selected && split && <div className="space-y-4"><div className="space-y-1 rounded-lg border p-4 text-sm">
        <p className="text-lg font-semibold">{selected.member_name}</p><p>Documento: {selected.cedula}</p><p>Plan anterior: {selected.previous_plan || "Sin plan"}{selected.previous_end ? ` · Vence: ${selected.previous_end}` : ""}</p>
        <p>Saldo anterior: {money(selected.balance_before)}</p>{selected.kind === "new_plan" && <p>Nuevo plan: {selected.plan_name} — {money(selected.plan_price)}</p>}
        <p className="font-semibold">Importe informado: {money(selected.amount)}</p><p>{selected.method}{selected.card_brand ? ` · ${selected.card_brand}` : ""}{selected.card_installments ? ` · ${selected.card_installments} cuota(s) en POS` : ""}</p>
        <p>A deuda anterior: {money(split.towardsBalance)}{selected.kind === "new_plan" ? ` · Al nuevo plan: ${money(split.towardsPlan)}` : ""}</p>
        <p className="font-semibold">Saldo restante: {money(selected.remaining_balance)}</p>
      </div>
      {selected.receipt_path ? <div className="space-y-2"><Button variant="outline" disabled={busy} onClick={receipt}>Preparar comprobante</Button>{receiptUrl && <a className="block text-sm text-blue-600 underline" href={receiptUrl} target="_blank" rel="noreferrer">Abrir comprobante (válido por 5 minutos)</a>}</div> : <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">Sin comprobante adjunto. Verificá el cobro en recepción.</p>}
      {reviewError && <p role="alert" className="text-sm text-red-600">{reviewError}</p>}
      {selected.status === "pending" ? <>
        {selected.kind === "new_plan" && <label className="block text-sm">Fecha de inicio del nuevo plan<input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={input} /><span className="text-xs text-muted-foreground">Revisá esta fecha, especialmente si el socio aún tiene días vigentes.</span></label>}
        <label className="block text-sm">Fecha del cobro<input type="date" max={localToday()} value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} className={input} /></label>
        {Number(selected.remaining_balance) > 0 && <label className="block text-sm">Vencimiento del saldo pendiente<input type="date" min={paymentDate} value={nextDue} onChange={(e) => setNextDue(e.target.value)} className={input} /><span className="text-xs text-muted-foreground">Obligatorio para aprobar un pago parcial.</span></label>}
        <label className="block text-sm">Nota interna / motivo de rechazo<textarea maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} className={input} /></label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-1" /><span>Verifiqué el cobro de {money(selected.amount)} por {selected.method} y revisé las fechas y el saldo restante.</span></label>
        <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" disabled={busy || !note.trim()} onClick={() => review("reject")}>Rechazar</Button><Button disabled={busy || !confirmed || !paymentDate || (selected.kind === "new_plan" && !startDate) || (Number(selected.remaining_balance) > 0 && !nextDue)} onClick={() => review("approve")}>{busy ? "Procesando…" : "Aprobar y registrar pago"}</Button></div>
      </> : <div className="text-sm"><p>Estado: {selected.status === "approved" ? "Aprobado" : "Rechazado"}</p>{selected.reviewed_at && <p>Revisado: {new Date(selected.reviewed_at).toLocaleString("es-UY")}</p>}{selected.start_date && <p>Inicio del plan: {selected.start_date}</p>}{selected.next_due && <p>Vencimiento del saldo: {selected.next_due}</p>}<p>{selected.review_note}</p></div>}
      </div>}
    </DialogContent></Dialog>
  </div>;
}
