// Dictado por voz del asistente: el audio se transcribe con OpenAI y NO se guarda (solo el texto vuelve al navegador).
export const MAX_AUDIO_BYTES = 3 * 1024 * 1024
export const MAX_SECONDS = 180
const KINDS: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-m4a': 'm4a' }

export function audioExtension(mime: unknown): string | null {
  return KINDS[String(mime ?? '').split(';')[0].trim().toLowerCase()] ?? null
}

export async function transcribeAudio(audio: Blob, filename: string, apiKey: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const form = new FormData()
  form.append('file', audio, filename)
  form.append('model', process.env.OPENAI_TRANSCRIBE_MODEL || 'gpt-4o-transcribe')
  form.append('language', 'es')
  form.append('response_format', 'json')
  form.append('prompt', 'Pedido dictado por el personal de un gimnasio en Uruguay a su asistente: socios, clases, horarios, planes, cobros, cédulas, celulares y montos en pesos.')
  const response = await fetchFn('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(50000), headers: { authorization: `Bearer ${apiKey}` }, body: form })
  if (!response.ok) throw new Error(`transcribe_http_${response.status}`)
  const data: any = await response.json()
  const text = typeof data?.text === 'string' ? data.text.trim() : ''
  if (!text) throw new Error('transcribe_empty')
  return text.slice(0, 3000)
}

// Valida y transcribe el multipart (audio + seconds). Devuelve { text } o { error, status }.
export async function transcribeRequest(form: FormData, apiKey: string | undefined, fetchFn: typeof fetch = fetch): Promise<{ text: string } | { error: string; status: number }> {
  const file = form.get('audio'), seconds = Number(form.get('seconds'))
  const ext = file instanceof Blob ? audioExtension(file.type) : null
  if (!(file instanceof Blob) || !ext) return { error: 'No recibí un audio válido.', status: 400 }
  if (file.size < 1000 || file.size > MAX_AUDIO_BYTES) return { error: 'El audio es demasiado corto o demasiado largo (máximo 3 minutos).', status: 413 }
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > MAX_SECONDS + 5) return { error: 'El audio dura más de 3 minutos.', status: 413 }
  if (!apiKey) return { error: 'La transcripción todavía no está configurada en el servidor.', status: 503 }
  try { return { text: await transcribeAudio(file, `pedido.${ext}`, apiKey, fetchFn) } }
  catch (e: any) { return e?.message === 'transcribe_empty' ? { error: 'No se escuchó nada en el audio. Probá de nuevo más cerca del micrófono.', status: 422 } : { error: 'No pude transcribir el audio ahora. Probá de nuevo en un momento.', status: 502 } }
}
