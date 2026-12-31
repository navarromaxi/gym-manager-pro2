"use client";

import { useEffect, useRef, useState } from "react";
import { authenticatedFetch } from "@/lib/authenticated-fetch";

type Turn = { role: "user" | "assistant"; text: string };
type Proposal = { message: string; proposal: unknown };
const MAX_SECONDS = 180;
type Row = { id: number; kind: "user" | "assistant" | "ok" | "err" | "hint"; text: string };
const INTRO = "Contame qué querés cargar. Por ejemplo: «creame una clase de cross a las 9 todos los martes» o «anotá a Maicol Machado, 099123456, con clase de prueba el lunes a las 19». Antes de guardar te pido confirmación. Podés escribirme o dictarme con el micrófono 🎙️ (hasta 3 minutos), y pedirme varias cosas juntas.";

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
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [rec, setRec] = useState<number | null>(null);
  const [voiceMsg, setVoiceMsg] = useState("");
  const recorder = useRef<{ mr: MediaRecorder; stream: MediaStream; timer: ReturnType<typeof setInterval>; seconds: number; cancelled: boolean } | null>(null);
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
    setText(""); setProposals([]); setBusy(true);
    const next = [...turns, { role: "user" as const, text: t }];
    setTurns(next); add("user", t);
    try {
      const r = await call(gymId, { op: "chat", messages: next.slice(-20) });
      const list: Proposal[] = r.proposals ?? (r.proposal ? [{ message: r.message, proposal: r.proposal }] : []);
      if (r.proposals?.length) { // varias acciones en un pedido: cada una con su resumen y su Confirmar
        setTurns([...next, { role: "assistant", text: `${r.lead ? `${r.message}\n\n` : ""}${list.map((x) => x.message).join("\n\n")}` }]);
        if (r.lead) add("assistant", r.message);
      } else { setTurns([...next, { role: "assistant", text: r.message }]); if (!list.length) add("assistant", r.message); }
      setProposals(list);
    } catch (e: any) { add("err", e.message); }
    setBusy(false);
  };
  const confirm = async (p: Proposal) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await call(gymId, { op: "confirm", proposal: p.proposal });
      setProposals((prev) => prev.filter((x) => x !== p)); setTurns((prev) => [...prev, { role: "assistant", text: "Hecho: " + r.done }]); add("ok", "✓ Listo: " + r.done);
      onChanged?.(); window.dispatchEvent(new Event("assistant-agent-changed")); // refresca leads y clases en pantalla
    } catch (e: any) { setProposals((prev) => prev.filter((x) => x !== p)); setTurns((prev) => [...prev, { role: "assistant", text: "No se pudo guardar." }]); add("err", e.message); }
    setBusy(false);
  };
  const cancel = (p: Proposal) => { setProposals((prev) => prev.filter((x) => x !== p)); setTurns((prev) => [...prev, { role: "assistant", text: "Propuesta cancelada." }]); add("hint", "Cancelado. No se guardó nada."); };

  const stopRecording = (cancelIt = false) => {
    const r = recorder.current;
    if (!r) return;
    r.cancelled = cancelIt; clearInterval(r.timer);
    if (r.mr.state !== "inactive") r.mr.stop();
  };
  const startRecording = async () => {
    if (busy || rec !== null) return;
    setVoiceMsg("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { setVoiceMsg("Este navegador no permite grabar audio. Probá con Chrome o Edge actualizado."); return; }
    let stream: MediaStream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { setVoiceMsg("No pude usar el micrófono. Permitilo en el candado de la barra de direcciones."); return; }
    const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((m) => MediaRecorder.isTypeSupported(m));
    const mr = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32000 });
    const chunks: Blob[] = [];
    const state = { mr, stream, seconds: 0, cancelled: false, timer: setInterval(() => { state.seconds += 1; setRec(state.seconds); if (state.seconds >= MAX_SECONDS) stopRecording(); }, 1000) };
    recorder.current = state;
    mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    mr.onstop = () => {
      stream.getTracks().forEach((t) => t.stop()); recorder.current = null; setRec(null);
      if (state.cancelled) return;
      void (async () => {
        setBusy(true); setVoiceMsg("Transcribiendo el audio…");
        try {
          const form = new FormData(); form.append("audio", new Blob(chunks, { type: mr.mimeType || "audio/webm" }), "pedido"); form.append("seconds", String(Math.max(1, state.seconds))); form.append("gymId", gymId);
          const response = await authenticatedFetch("/api/assistant-agent", { method: "POST", body: form });
          const d = await response.json().catch(() => ({}));
          if (!response.ok || !d.text) setVoiceMsg(d.error || "No pude transcribir el audio. Probá de nuevo.");
          else { setText((prev) => `${prev ? prev + " " : ""}${d.text}`.slice(0, 3000)); setVoiceMsg("Revisá el texto y apretá Enviar."); }
        } catch { setVoiceMsg("No pude conectarme. Probá de nuevo."); }
        setBusy(false);
      })();
    };
    mr.start(); setRec(0);
  };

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
        {!busy && proposals.map((p, i) => <div key={i} className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-slate-900">
          {proposals.length > 1 && <p className="whitespace-pre-wrap">{p.message}</p>}
          <div className="flex gap-2">
            <button type="button" onClick={() => void confirm(p)} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">Confirmar</button>
            <button type="button" onClick={() => cancel(p)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100">Cancelar</button>
          </div>
        </div>)}
        <div ref={end} />
      </div>
      {rec !== null && <div className="flex items-center gap-2 border-t border-slate-200 bg-red-50 px-3 py-2 text-sm text-red-800"><span className="h-2 w-2 animate-pulse rounded-full bg-red-600" /> Grabando {Math.floor(rec / 60)}:{String(rec % 60).padStart(2, "0")} (máximo 3:00)
        <button type="button" onClick={() => stopRecording()} className="ml-auto rounded-lg bg-red-600 px-3 py-1 text-xs font-semibold text-white">Terminar</button><button type="button" onClick={() => stopRecording(true)} className="rounded-lg border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-red-700">Cancelar</button></div>}
      {voiceMsg && rec === null && <p className="border-t border-slate-200 px-3 pt-2 text-xs text-slate-600">{voiceMsg}</p>}
      <form className="flex gap-2 border-t border-slate-200 p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={3000} placeholder="Ej: creame una clase de cross los martes a las 9"
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
          className="flex-1 resize-none rounded-lg border border-slate-300 bg-white p-2 text-sm text-slate-900 placeholder:text-slate-400 caret-slate-900" />
        <button type="button" aria-label="Dictar por voz" title="Dictar por voz (máx. 3 min). El audio se envía a OpenAI para transcribirlo y no se guarda." disabled={busy || rec !== null} onClick={() => void startRecording()} className="rounded-lg border border-blue-600 bg-white px-3 text-lg hover:bg-blue-50 disabled:opacity-50">🎙️</button>
        <button type="submit" disabled={busy} className="rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">Enviar</button>
      </form>
    </aside>}
  </>;
}
