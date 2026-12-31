const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const load = (file, extra = {}) => {
  const out = ts.transpileModule(fs.readFileSync(path.join(__dirname, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const context = { exports: {}, require, Intl, Date, Set, Map, Promise, Math, Number, String, JSON, Array, Object, Error, AbortSignal, FormData, Blob, Uint8Array, Buffer, console, process: { env: { OPENAI_API_KEY: 'k', SUPABASE_SERVICE_ROLE_KEY: 'srv' } }, ...extra }
  vm.runInNewContext(out, context)
  return context.exports
}
const form = (over = {}) => { const f = new FormData(); f.set('audio', new Blob([new Uint8Array(2000)], { type: 'audio/webm;codecs=opus' }), 'x'); f.set('seconds', '30'); for (const [k, v] of Object.entries(over)) v === null ? f.delete(k) : f.set(k, v); return f }
const okFetch = async () => ({ ok: true, json: async () => ({ text: ' creame una clase de cross ' }) })

test('dictado: transcribe en español y devuelve solo el texto', async () => {
  const v = load('../lib/voice-transcribe.ts')
  let seen
  const r = await v.transcribeRequest(form(), 'k', async (url, init) => { seen = { url, init }; return okFetch() })
  assert.equal(r.text, 'creame una clase de cross'); assert.equal(seen.init.body.get('language'), 'es')
})
test('dictado: rechaza audio inválido, largo, corto o sin clave', async () => {
  const v = load('../lib/voice-transcribe.ts')
  const st = async (f, key = 'k') => (await v.transcribeRequest(f, key, okFetch)).status
  assert.equal(await st(form({ audio: null })), 400); assert.equal(await st(form({ seconds: '400' })), 413); assert.equal(await st(form(), ''), 503)
  const tiny = form(); tiny.set('audio', new Blob([new Uint8Array(10)], { type: 'audio/webm' }), 'x'); assert.equal(await st(tiny), 413)
  assert.equal((await v.transcribeRequest(form(), 'k', async () => ({ ok: false, status: 500 }))).status, 502)
})
test('gimnasio: un pedido con dos acciones devuelve dos propuestas firmadas', async () => {
  const script = [['propose_create_class', { title: 'Cross', weekday: 2, time: '09:00', durationMinutes: 60, capacity: 15 }], ['propose_create_class', { title: 'Funcional', weekday: 4, time: '18:00', durationMinutes: 60, capacity: 15 }], ['reply', { message: 'Preparé las dos.' }]]
  const fetch = async () => { const [name, args] = script.shift(); return { ok: true, json: async () => ({ status: 'completed', output: [{ type: 'function_call', name, call_id: 'c' + script.length, arguments: JSON.stringify(args) }] }) } }
  const a = load('../lib/assistant-agent.ts', { fetch })
  const r = await a.chat('g1', 'Club', { ...a.DEFAULT_SETTINGS, enabled: true, allow_classes: true }, [{ role: 'user', text: 'creame cross los martes a las 9 y funcional los jueves a las 18' }], {}, Date.UTC(2026, 11, 31, 15))
  assert.equal(r.proposals.length, 2); assert.match(r.proposals[0].message, /Cross/); assert.match(r.proposals[1].message, /Funcional/)
  assert.equal(r.message, 'Preparé las dos.'); assert.equal(r.lead, true); assert.ok(r.proposals[0].proposal.sig)
})
