"use client";

import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { expiringContactedChanges, markMemberAlert, setComplementContacted } from "@/features/members/alert-actions";
import { getLatestPlanStartDateByMember } from "@/features/members/member-utils";
import type { CustomPlan, Member, Payment, Plan } from "@/lib/supabase";
import { authenticatedFetch } from "@/lib/authenticated-fetch";
import { ALERTS, TOKENS, alertRecipients, renderAlertMessage, templateError, whatsappPhone, type AlertId } from "@/lib/alert-messages";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const defaults = () => Object.fromEntries(ALERTS.map((a) => [a.id, a.template])) as Record<AlertId, string>;
type Toast = { id: number; memberId: string; text: string; failed?: boolean; undo?: () => Promise<void> };
const input = "w-full rounded-md border border-slate-300 bg-white p-3 text-slate-950";

export function AlertMessageManagement({ gymId, gymName, members, payments, plans, customPlans, setMembers, setCustomPlans }: {
  gymId: string; gymName: string; members: Member[]; payments: Payment[]; plans: Plan[]; customPlans: CustomPlan[];
  setMembers: Dispatch<SetStateAction<Member[]>>; setCustomPlans: Dispatch<SetStateAction<CustomPlan[]>>;
}) {
  const [alertId, setAlertId] = useState<AlertId>("expiring");
  const [drafts, setDrafts] = useState(defaults);
  const [saved, setSaved] = useState(defaults);
  const [loaded, setLoaded] = useState(false);
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(25);
  const [previewId, setPreviewId] = useState("");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextToastId = useRef(0);
  const marking = useRef(new Set<string>());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const pending = timers.current;
    return () => { pending.forEach(clearTimeout); };
  }, []);
  const dismiss = (id: number) => setToasts((current) => current.filter((t) => t.id !== id));
  function showToast(toast: Omit<Toast, "id">) {
    const id = ++nextToastId.current;
    setToasts((current) => [...current, { ...toast, id }]);
    // Los errores quedan hasta que se cierran a mano.
    if (!toast.failed) {
      const timer = setTimeout(() => { timers.current.delete(timer); dismiss(id); }, 10000);
      timers.current.add(timer);
    }
  }
  async function runUndo(toast: Toast, member: string) {
    dismiss(toast.id);
    try {
      await toast.undo!();
      showToast({ memberId: toast.memberId, text: `Listo, ${member} volvió a la lista.` });
    } catch (err) {
      console.error("Error deshaciendo contacto:", err);
      showToast({ memberId: toast.memberId, text: `No se pudo deshacer el cambio de ${member}.`, failed: true, undo: toast.undo });
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    setLoaded(false); setError("");
    void (async () => {
      try {
        const response = await authenticatedFetch(`/api/admin/alert-messages?gymId=${encodeURIComponent(gymId)}`, { signal: controller.signal, cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "No se pudieron cargar las plantillas.");
        if (controller.signal.aborted) return;
        const templates = defaults();
        for (const row of data.templates) if (ALERTS.some((a) => a.id === row.alert_id)) templates[row.alert_id as AlertId] = row.message;
        setDrafts(templates); setSaved(templates); setLoaded(true);
      } catch (err) { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "No se pudieron cargar las plantillas."); }
    })();
    return () => controller.abort();
  }, [gymId, reload]);

  const { groups, complementByMember } = useMemo(() => alertRecipients(gymId, members, payments, plans, customPlans), [gymId, members, payments, plans, customPlans]);
  const alert = ALERTS.find((a) => a.id === alertId)!;
  const normalized = query.trim().toLocaleLowerCase("es");
  const recipients = groups[alertId].filter((m) => [m.name, m.cedula, m.phone].some((value) => value?.toLocaleLowerCase("es").includes(normalized)));
  const preview = recipients.find((m) => m.id === previewId) ?? recipients[0];
  const draft = drafts[alertId];
  const validation = templateError(draft);
  const dirty = draft !== saved[alertId];
  const messageFor = (member: Member) => renderAlertMessage(draft, member, gymName, alertId === "complement" ? complementByMember.get(member.id) : undefined);
  async function markContacted(member: Member) {
    const key = `${alertId}:${member.id}`;
    if (marking.current.has(key)) return;
    marking.current.add(key);
    try {
      let undo: () => Promise<void>;
      if (alertId === "complement") {
        const plan = complementByMember.get(member.id);
        if (!plan) return;
        const apply = async (value: string | null) => {
          const changes = await setComplementContacted(gymId, plan.id, value);
          setCustomPlans((current) => current.map((p) => p.id === plan.id ? { ...p, ...changes } : p));
        };
        await apply(plan.end_date.slice(0, 10));
        undo = () => apply(plan.contacted_end_date ?? null);
      } else {
        let update: Partial<Member>;
        let previous: Partial<Member>;
        if (alertId === "expiring") {
          update = expiringContactedChanges(member);
          previous = { expiring_soon_contacted: false, expiring_contacted_for: null };
        } else if (alertId === "follow_up") {
          update = { followed_up: true };
          previous = { followed_up: false };
        } else if (alertId === "long_plan") {
          const start = getLatestPlanStartDateByMember(payments.filter((p) => p.gym_id === gymId)).get(member.id);
          if (!start) throw new Error("El socio no tiene inicio de plan.");
          update = { long_plan_followed_up_for: start.slice(0, 10) };
          previous = { long_plan_followed_up_for: member.long_plan_followed_up_for ?? null };
        } else return;
        const apply = async (values: Partial<Member>) => {
          const changes = await markMemberAlert(gymId, member.id, values);
          setMembers((current) => current.map((m) => m.id === member.id ? { ...m, ...changes } : m));
        };
        await apply(update);
        undo = () => apply(previous);
      }
      showToast({ memberId: member.id, text: alertId === "expiring" ? `${member.name} pasó a ya contactados.` : `${member.name} salió de esta alerta.`, undo: () => undo() });
    } catch (err) {
      console.error("Error marcando socio como contactado:", err);
      showToast({ memberId: member.id, text: `Se abrió WhatsApp, pero no se pudo marcar a ${member.name} como contactado. Sigue en esta lista.`, failed: true });
    } finally { marking.current.delete(key); }
  }
  async function save() {
    if (!loaded || validation || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await authenticatedFetch("/api/admin/alert-messages", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gymId, alertId, message: draft }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "No se pudo guardar.");
      setSaved((current) => ({ ...current, [alertId]: draft.trim() }));
      setDrafts((current) => ({ ...current, [alertId]: draft.trim() }));
      setNotice("Plantilla guardada para este club.");
    } catch (err) { setError(err instanceof Error ? err.message : "No se pudo guardar."); }
    finally { setBusy(false); }
  }
  return <div className="space-y-6">
    <div><h2 className="text-xl font-bold">Mensajes por alertas</h2><p className="text-sm text-muted-foreground">Elegí una alerta, personalizá la plantilla de {gymName} y revisá el mensaje de cada socio. WhatsApp se abre con el texto listo; el envío lo confirmás allí.</p></div>
    {error && <div role="alert" className="rounded-lg bg-red-50 p-4 text-red-800">{error}{!loaded && <Button variant="outline" className="ml-3" onClick={() => setReload((value) => value + 1)}>Reintentar</Button>}</div>}
    {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-900">{notice}</p>}
    {!loaded && !error && <p role="status">Cargando plantillas…</p>}
    <div className="grid gap-6 lg:grid-cols-2">
      <Card><CardHeader><CardTitle>Alerta y plantilla</CardTitle></CardHeader><CardContent className="space-y-4">
        <label className="block space-y-2"><span className="font-medium">Filtrar por alerta</span><select className={input} value={alertId} disabled={busy} onChange={(e) => { setAlertId(e.target.value as AlertId); setLimit(25); setPreviewId(""); setNotice(""); }}>
          {ALERTS.map((a) => <option key={a.id} value={a.id}>{a.label} ({groups[a.id].length})</option>)}
        </select></label>
        <p className="text-sm text-muted-foreground">{alert.description}</p>
        <label className="block space-y-2"><span className="font-medium">Mensaje de esta alerta</span><textarea className={input} rows={6} maxLength={2000} disabled={!loaded || busy} value={draft} onChange={(e) => { setDrafts((current) => ({ ...current, [alertId]: e.target.value })); setNotice(""); }} /></label>
        <p className="text-xs text-muted-foreground">Insertar datos del socio ({draft.length}/2000 caracteres):</p>
        <div className="flex flex-wrap gap-2">{TOKENS.filter((token) => alertId === "complement" || !token.includes("complemento")).map((token) => <button key={token} type="button" disabled={!loaded || busy} className="rounded border border-slate-300 px-2 py-1 text-xs disabled:opacity-50" onClick={() => setDrafts((current) => ({ ...current, [alertId]: `${current[alertId]} {${token}}` }))}>{`{${token}}`}</button>)}</div>
        {validation && <p role="alert" className="text-sm text-red-600">{validation}</p>}
        {dirty && <p className="text-sm text-amber-600">Cambios sin guardar. Guardá la plantilla antes de abrir WhatsApp.</p>}
        <div className="flex flex-wrap gap-2"><Button disabled={!loaded || busy || !!validation || !dirty} onClick={save}>{busy ? "Guardando…" : "Guardar plantilla"}</Button><Button variant="outline" disabled={!loaded || busy} onClick={() => { setDrafts((current) => ({ ...current, [alertId]: alert.template })); setNotice(""); }}>Usar mensaje sugerido</Button></div>
      </CardContent></Card>
      <Card><CardHeader><CardTitle>Vista previa</CardTitle></CardHeader><CardContent className="space-y-4">
        {preview ? <><label className="block space-y-2"><span>Socio de ejemplo</span><select className={input} value={preview.id} onChange={(e) => setPreviewId(e.target.value)}>{recipients.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label><p className="whitespace-pre-wrap break-words rounded-lg bg-emerald-50 p-4 text-emerald-950">{messageFor(preview)}</p></> : <p className="text-muted-foreground">No hay socios para esta alerta y búsqueda. Podés dejar la plantilla preparada.</p>}
        <p className="text-sm text-muted-foreground">Al abrir WhatsApp, el socio se marca como contactado en plan por vencer, seguimiento inicial, planes largos y complementos. En las demás alertas no cambia nada. Los teléfonos uruguayos se completan con +598; para otros países, guardalos con + y código de país.</p>
      </CardContent></Card>
    </div>
    <Card><CardHeader><CardTitle>Socios con esta alerta ({recipients.length})</CardTitle></CardHeader><CardContent className="space-y-4">
      <label className="block space-y-2"><span>Buscar por nombre, cédula o teléfono</span><input className={input} value={query} onChange={(e) => { setQuery(e.target.value); setLimit(25); }} /></label>
      <p className="text-sm text-muted-foreground">{groups[alertId].length} socios en la alerta · Cada socio aparece una sola vez. Antes de reclamar un pago, revisá si tiene una solicitud pendiente en Nuevo pago QR.</p>
      {recipients.slice(0, limit).map((member) => {
        const phone = whatsappPhone(member.phone ?? "");
        const text = messageFor(member);
        const canOpen = loaded && !busy && !dirty && !validation && phone;
        return <div key={member.id} className="space-y-3 rounded-lg border p-4">
          <div className="flex flex-wrap items-center justify-between gap-3"><div><p className="font-semibold">{member.name}</p><p className="text-sm text-muted-foreground">{member.phone || "Sin teléfono"} · {member.plan || "Sin plan"}</p></div>
            {canOpen ? <Button asChild variant="outline"><a href={`https://wa.me/${phone}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" onClick={() => void markContacted(member)} aria-label={`Abrir WhatsApp de ${member.name}`}>Abrir WhatsApp</a></Button> : <Button variant="outline" disabled>{!phone ? "Sin teléfono válido" : "Abrir WhatsApp"}</Button>}
          </div><details><summary className="cursor-pointer text-sm">Ver mensaje para {member.name}</summary><p className="mt-2 whitespace-pre-wrap break-words text-sm">{text}</p></details>
        </div>;
      })}
      {!recipients.length && <p>No hay socios que coincidan con esta selección.</p>}
      {limit < recipients.length && <Button variant="outline" onClick={() => setLimit((value) => value + 25)}>Mostrar más ({recipients.length - limit} restantes)</Button>}
    </CardContent></Card>
    <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-center gap-2">
      {toasts.slice(-4).map((toast) => <div key={toast.id} role={toast.failed ? "alert" : "status"} className={`pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-lg px-4 py-3 text-sm text-white shadow-lg ${toast.failed ? "bg-red-700" : "bg-slate-900"}`}>
        <span className="min-w-0 flex-1 break-words">{toast.text}</span>
        {toast.undo && <button type="button" className="shrink-0 rounded px-2 py-1 font-semibold underline" onClick={() => void runUndo(toast, members.find((m) => m.id === toast.memberId)?.name ?? "el socio")}>Deshacer</button>}
        <button type="button" className="shrink-0 rounded px-2 py-1" aria-label="Cerrar aviso" onClick={() => dismiss(toast.id)}>✕</button>
      </div>)}
    </div>
  </div>;
}
