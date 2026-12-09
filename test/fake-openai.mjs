// Stand-in for an OpenAI-compatible chat API in tests. Records each request.
// The model id picks the behaviour:
//   any model     streams Hebrew split inside a character, with reasoning fields first
//   strict-model  answers 400 while the request asks for stream_options
//   no-usage      never reports usage
//   slow-model    streams one piece, then holds the stream open until the client goes
//   late-model    answers like any model, a second late: time to change something meanwhile
// A JSON array of strings (a card's prose) comes back as the same array, each string marked `ע:`;
// text holding placeholders (⟦0⟧) comes back marked `ע:`, placeholders kept.
import { createServer } from 'node:http'

const answerTo = content => {
  try {
    const list = JSON.parse(content)
    if (Array.isArray(list)) return JSON.stringify(list.map(s => `ע:${s}`))
  } catch {}
  if (content.includes('⟦')) return `ע:${content}`
  return 'שלום `code`'
}

export function startFakeOpenAI() {
  const requests = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', c => { body += c })
    req.on('end', async () => {
      if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) { res.writeHead(404).end(); return }
      const json = JSON.parse(body)
      const record = { url: req.url, authorization: req.headers.authorization, body: json, isAborted: false }
      requests.push(record)
      res.on('close', () => { record.isAborted = !res.writableFinished })
      if (json.model === 'strict-model' && json.stream_options) {
        res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"unknown field stream_options"}}')
        return
      }
      if (json.model === 'late-model') await new Promise(r => setTimeout(r, 1000))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const frame = o => `data: ${JSON.stringify(o)}\n\n`
      if (json.model === 'slow-model') { res.write(frame({ choices: [{ delta: { content: 'PARTIAL' } }] })); return }
      res.write(frame({ choices: [{ delta: { role: 'assistant', reasoning_content: 'SECRET-THOUGHT', reasoning: 'SECRET-REASONING' } }] }))
      const bytes = Buffer.from(frame({ choices: [{ delta: { content: json.model === 'rename-path' ? 'Fix src/app.jsx' : answerTo(json.messages.at(-1)?.content) } }] }))
      // Split inside the first Hebrew letter (2 bytes in UTF-8).
      const cut = bytes.findIndex(b => b >= 0x80) + 1
      res.write(bytes.subarray(0, cut))
      await new Promise(r => setTimeout(r, 20))
      res.write(bytes.subarray(cut))
      if (json.stream_options?.include_usage && json.model !== 'no-usage') {
        res.write(frame({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3 } }))
      }
      res.end('data: [DONE]\n\n')
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => server.close() })))
}
