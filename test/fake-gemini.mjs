// Stand-in for the Gemini API in tests. Records each generate request body.
import { createServer } from 'node:http'

export function startFakeGemini() {
  const requests = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', c => { body += c })
    req.on('end', async () => {
      if (req.headers['x-goog-api-key'] !== 'test-key') { res.writeHead(403).end(); return }
      if (req.method === 'GET' && req.url.startsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ models: [
          { name: 'models/gemini-test', displayName: 'Gemini Test', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/text-embedding-x', displayName: 'Embed', supportedGenerationMethods: ['embedContent'] },
        ] }))
        return
      }
      requests.push(JSON.parse(body))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const frame = JSON.stringify({ candidates: [{ content: { parts: [{ text: 'שלום `code`' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3 } })
      const bytes = Buffer.from(`data: ${frame}\n\n`)
      // Split inside the first Hebrew letter (2 bytes in UTF-8).
      const cut = bytes.indexOf(Buffer.from('ש')) + 1
      res.write(bytes.subarray(0, cut))
      await new Promise(r => setTimeout(r, 20))
      res.end(bytes.subarray(cut))
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, requests, close: () => server.close() })))
}
