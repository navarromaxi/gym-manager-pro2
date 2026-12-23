"use client";

import { useEffect, useRef, useState } from "react";
import { authenticatedFetch } from "@/lib/authenticated-fetch";

type Turn = { role: "user" | "assistant"; text: string };
type Row = { id: number; kind: "user" | "assistant" | "ok" | "err" | "hint"; text: string };
const INTRO = "Contame qué querés cargar. Por ejemplo: «creame una clase de cross a las 9 todos los martes» o «anotá a Maicol Machado, 099123456, con clase de prueba el lunes a las 19». Antes de guardar te pido confirmación.";

async function call(gymId: string, body: Record<string, unknown>) {
  const response = await authenticatedFetch("/api/assistant-agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ gymId, ...body }) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "No se pudo completar la operación.");
  return data;
}

/** Botón flotante (se puede mover) que abre el chat del asistente virtual. Solo se muestra si el gimnasio lo activó en Administración. */
export function AssistantAgentWidget({ gymId, onChanged }: { gymId: string; onChanged?: () => void }) {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ r: number; b: number }>({ r: 20, b: 20 });
  const [dragging, setDragging] = useState(false);
  const [rows, setRows] = useState<Row[]>([{ id: 0, kind: "hint", text: INTRO }]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [proposal, setProposal] = useState<any>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const drag = useRef<{ x: number; y: number; r: number; b: number; moved: boolean } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const seq = useRef(1);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const response = await authenticatedFetch(`/api/assistant-agent?gymId=${encodeURIComponent(gymId)}`);
        const data = await response.json().catch(() => ({}));
        if (live && response.ok) setEnabled(data.settings?.enabled === true);
      } catch { /* sin sesión o sin red: queda oculto */ }
    })();
    try { const saved = JSON.parse(localStorage.getItem("assistantFabPos") || "null"); if (saved) setPos(saved); } catch { /* posición por defecto */ }
    return () => { live = false; };
  }, [gymId]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [rows, open]);

  if (!enabled) return null;
  const add = (kind: Row["kind"], t: string) => setRows((prev) => [...prev, { id: seq.current++, kind, text: t }]);
  const clamp = (r: number, b: number) => ({ r: Math.max(4, Math.min(window.innerWidth - 190, r)), b: Math.max(4, Math.min(window.innerHeight - 56, b)) });

  const send = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setText(""); setProposal(null); setBusy(true);
    const next = [...turns, { role: "user" as const, text: t }];
    setTurns(next); add("user", t);
    try {
      const r = await call(gymId, { op: "chat", messages: next.slice(-20) });
      setTurns([...next, { role: "assistant", text: r.message }]); add("assistant", r.message); setProposal(r.proposal ?? null);
    } catch (e: any) { add("err", e.message); }
    setBusy(false);
  };
  const confirm = async () => {
    const p = proposal; if (!p || busy) return;
    setBusy(true);
    try {
      const r = await call(gymId, { op: "confirm", proposal: p });
      setProposal(null); setTurns((prev) => [...prev, { role: "assistant", text: "Hecho: " + r.done }]); add("ok", "✓ Listo: " + r.done);
      onChanged?.(); window.dispatchEvent(new Event("assistant-agent-changed")); // refresca leads y clases en pantalla
    } catch (e: any) { setProposal(null); setTurns((prev) => [...prev, { role: "assistant", text: "No se pudo guardar." }]); add("err", e.message); }
    setBusy(false);
  };
  const cancel = () => { setProposal(null); setTurns((prev) => [...prev, { role: "assistant", text: "Propuesta cancelada." }]); add("hint", "Cancelado. No se guardó nada."); };

  return <>
    {!open && <button type="button" aria-label="Abrir el asistente virtual"
      style={{ right: pos.r, bottom: pos.b, touchAction: "none" }}
      className={`fixed z-40 select-none rounded-full bg-blue-600 px-5 py-3 text-sm font-semibold text-white shadow-xl hover:bg-blue-700 ${dragging ? "cursor-grabbing opacity-90" : "cursor-grab"}`}
      onPointerDown={(e) => { drag.current = { x: e.clientX, y: e.clientY, r: pos.r, b: pos.b, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { const d = drag.current; if (!d) return; const dx = e.clientX - d.x, dy = e.clientY - d.y; if (!d.moved && Math.hypot(dx, dy) < 6) return; d.moved = true; setDragging(true); setPos(clamp(d.r - dx, d.b - dy)); }}
      onPointerUp={() => { const d = drag.current; drag.current = null; setDragging(false); if (d?.moved) localStorage.setItem("assistantFabPos", JSON.stringify(pos)); else setOpen(true); }}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(true); } }}>
      ✨ Asistente virtual
    </button>}
    {open && <aside aria-label="Asistente virtual" className="fixed inset-y-0 right-0 z-50 flex w-full max-w-[400px] flex-col bg-white shadow-2xl">
      <header className="flex items-center justify-between border-b border-slate-200 bg-blue-600 px-4 py-3 text-white">
        <strong>✨ Asistente virtual</strong>
        <button type="button" aria-label="Cerrar" onClick={() => setOpen(false)} className="rounded px-2 py-1 hover:bg-blue-700">✕</button>
      </header>
      <div className="flex flex-1 flex-col gap-2 overflow-auto p-4">
        {rows.map((r) => <div key={r.id} className={`max-w-[88%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm ${
          r.kind === "user" ? "self-end bg-blue-600 text-white" : r.kind === "ok" ? "self-start bg-emerald-100 text-emerald-900" : r.kind === "err" ? "self-start bg-red-50 text-red-800"
          : r.kind === "hint" ? "self-center bg-transparent text-xs text-slate-500" : "self-start bg-slate-100 text-slate-900"}`}>{r.text}</div>)}
        {busy && <div className="self-center text-xs text-slate-500">Pensando…</div>}
        {proposal && !busy && <div className="flex gap-2">
          <button type="button" onClick={confirm} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">Confirmar</button>
          <button type="button" onClick={cancel} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">Cancelar</button>
        </div>}
        <div ref={end} />
      </div>
      <form className="flex gap-2 border-t border-slate-200 p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={3000} placeholder="Ej: creame una clase de cross los martes a las 9"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
          className="flex-1 resize-none rounded-lg border border-slate-300 bg-white p-2 text-sm text-slate-900 placeholder:text-slate-400 caret-slate-900" />
        <button type="submit" disabled={busy} className="rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">Enviar</button>
      </form>
    </aside>}
  </>;
}
