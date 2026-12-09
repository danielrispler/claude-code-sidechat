// The OpenAI-compatible chat client: one streaming POST to <baseUrl>/chat/completions.
// A preset fills in the base URL; the model id is always the profile's own, typed by hand.

import { windowError } from './window-error.mjs'

export const PRESETS = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1', // keyless
}

// Invalid header errors can quote the Authorization value, so validate before fetch.
export const validApiKey = key => key === undefined || (typeof key === 'string' && !/[^\x20-\x7e]/.test(key))

// Streams one answer, calling onChunk with each piece of text; aborting `signal`
// ends the request at once. Resolves { text, tokens? }; tokens stay undefined
// when the provider reports no usage.
export async function chatCompletion({ baseUrl, model, key, system, messages, onChunk, signal, timeoutMs }) {
  if (!baseUrl) throw windowError('missingBaseUrl')
  if (!model) throw windowError('missingModel')
  if (!validApiKey(key)) throw windowError('invalidApiKey')
  const body = {
    model,
    stream: true,
    messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages],
  }
  const call = withUsage => fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST', redirect: 'error',
    headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(withUsage ? { ...body, stream_options: { include_usage: true } } : body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
  })
  let res = await call(true)
  // Some providers refuse stream_options: ask once more without usage.
  if (res.status === 400) {
    await res.body?.cancel()
    res = await call(false)
  }
  if (!res.ok) { await res.body?.cancel(); throw new Error(`HTTP ${res.status}`) }

  let text = ''
  let usage
  const decoder = new TextDecoder() // stream: true keeps a character split across chunks whole
  let buffer = ''
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true })
    let nl
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      let e
      try { e = JSON.parse(line.slice(5)) } catch { continue } // includes [DONE]
      // Only `content`: reasoning fields (reasoning_content, reasoning) never reach the window.
      const piece = e.choices?.[0]?.delta?.content
      if (typeof piece === 'string' && piece) { text += piece; onChunk?.(piece) }
      if (e.usage) usage = e.usage
    }
  }
  if (!usage) return { text }
  const tokens = {
    in: usage.prompt_tokens,
    out: usage.completion_tokens,
    thinking: usage.completion_tokens_details?.reasoning_tokens,
    cached: usage.prompt_tokens_details?.cached_tokens,
  }
  return { text, tokens: Object.fromEntries(Object.entries(tokens).filter(([, v]) => v != null)) }
}
