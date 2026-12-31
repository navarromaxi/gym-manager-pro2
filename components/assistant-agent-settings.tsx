"use client";

import { useEffect, useState } from "react";
import { authenticatedFetch } from "@/lib/authenticated-fetch";
import { Button } from "@/components/ui/button";

type Settings = { enabled: boolean; allow_classes: boolean; allow_leads: boolean; allow_members: boolean; instructions: string };

/** Administración > Asistente virtual: encender/apagar y elegir qué puede hacer. */
export function AssistantAgentSettings({ gymId }: { gymId: string }) {
  const [s, setS] = useState<Settings | null>(null);
  const [ready, setReady] = useState(true);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [membersReady, setMembersReady] = useState(true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    (async () => {
      const response = await authenticatedFetch(`/api/assistant-agent?gymId=${encodeURIComponent(gymId)}`);
      const data = await response.json().catch(() => ({}));
      if (response.ok) { setS(data.settings); setReady(data.ready); setAiConfigured(data.aiConfigured); setMembersReady(data.membersReady !== false); } else setMessage(data.error || "No se pudo cargar la configuración.");
    })().catch(() => setMessage("No se pudo cargar la configuración."));
  }, [gymId]);
  const save = async () => {
    if (!s) return;
    setBusy(true); setMessage("");
    const response = await authenticatedFetch("/api/assistant-agent", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ gymId, settings: s }) });
    const data = await response.json().catch(() => ({}));
    setMessage(response.ok ? "✓ Se guardó. Si lo activaste, el botón aparece al recargar la página." : data.error || "No se pudo guardar.");
    setBusy(false);
  };
  const check = "h-4 w-4 accent-blue-600";
  if (!s) return <p className="text-sm text-slate-600">{message || "Cargando…"}</p>;
  return <div className="max-w-2xl space-y-4 rounded-lg border border-slate-200 bg-white p-5 text-slate-900 [color-scheme:light]">
    <p className="text-sm text-slate-600">Un chat para el personal: le escribís lo que querés cargar («creame una clase de cross los martes a las 9») y el asistente lo prepara. <b>Nada se guarda hasta que apretás Confirmar.</b> Aparece como un botón flotante, que se puede mover, abajo a la derecha.</p>
    {!ready && <p role="alert" className="rounded bg-amber-50 p-3 text-sm text-amber-900">Falta ejecutar el SQL 003 (docs/assistant/003-asistente-interno.sql) en Supabase.</p>}
    {!aiConfigured && <p role="alert" className="rounded bg-amber-50 p-3 text-sm text-amber-900">Falta configurar la clave de IA en el servidor.</p>}
    <label className="flex items-center gap-2 font-semibold text-slate-900"><input type="checkbox" className={check} checked={s.enabled} onChange={(e) => setS({ ...s, enabled: e.target.checked })} /> Mostrar el asistente virtual</label>
    <label className="flex items-center gap-2 text-sm text-slate-900"><input type="checkbox" className={check} checked={s.allow_classes} onChange={(e) => setS({ ...s, allow_classes: e.target.checked })} /> Puede proponer clases semanales</label>
    <label className="flex items-center gap-2 text-sm text-slate-900"><input type="checkbox" className={check} checked={s.allow_leads} onChange={(e) => setS({ ...s, allow_leads: e.target.checked })} /> Puede anotar leads con clase de prueba</label>
    <label className="flex items-center gap-2 text-sm text-slate-900"><input type="checkbox" className={check} disabled={!membersReady} checked={s.allow_members} onChange={(e) => setS({ ...s, allow_members: e.target.checked })} /> Puede dar de alta socios y registrar pagos de renovación (efectivo o transferencia, completos en una cuota)</label>
    {!membersReady && <p role="alert" className="rounded bg-amber-50 p-3 text-sm text-amber-900">Para habilitar las altas de socios falta ejecutar el SQL 004 (docs/assistant/004-asistente-altas.sql).</p>}
    <p className="text-sm text-slate-600">Siempre puede consultar el resumen de un socio por nombre y apellido o por cédula.</p>
    <label className="block text-sm font-semibold text-slate-900">Indicaciones propias del gimnasio (opcional)
      <textarea className="mt-1 w-full rounded-md border border-slate-300 bg-white p-2 text-slate-950" rows={3} maxLength={2000} value={s.instructions}
        placeholder="Ej: las clases de Cross duran 45 minutos y tienen cupo 20." onChange={(e) => setS({ ...s, instructions: e.target.value })} />
    </label>
    <Button type="button" className="bg-blue-600 text-white hover:bg-blue-700" disabled={busy} onClick={save}>{busy ? "Guardando…" : "Guardar"}</Button>
    {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
  </div>;
}
