// Plays the Apple helper in tests: the same JSON-lines protocol, no translation.
// STUB_APPLE_STATUS is the pack status it reports (default `installed`).
// STUB_APPLE_MODE: `upper` (default) returns each segment upper-cased;
// `drop-mask` also drops every ⟦n⟧ placeholder; `crash-first` exits on the
// first translate it ever gets (a marker file beside the log remembers it).
// STUB_APPLE_LOG gets one line per start (`start <pid>`) and per request.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const { STUB_APPLE_STATUS = 'installed', STUB_APPLE_MODE = 'upper', STUB_APPLE_LOG } = process.env
const note = line => STUB_APPLE_LOG && appendFileSync(STUB_APPLE_LOG, `${line}\n`)
const reply = o => process.stdout.write(`${JSON.stringify(o)}\n`)
note(`start ${process.pid}`)

createInterface({ input: process.stdin }).on('line', async line => {
  const req = JSON.parse(line)
  note(`${req.op} ${req.from}>${req.to}`)
  if (req.op === 'status' && process.env.STUB_APPLE_DELAY) await new Promise(r => setTimeout(r, Number(process.env.STUB_APPLE_DELAY)))
  if (req.op === 'status') return reply({ id: req.id, status: STUB_APPLE_STATUS })
  if (req.op !== 'translate') return reply({ id: req.id, error: `unknown op: ${req.op}` })
  const crashed = `${STUB_APPLE_LOG}.crashed`
  if (STUB_APPLE_MODE === 'crash-first' && !existsSync(crashed)) { writeFileSync(crashed, ''); process.exit(1) }
  const texts = req.texts.map(t => (STUB_APPLE_MODE === 'drop-mask' ? t.replace(/⟦\d+⟧/g, '') : t).toUpperCase())
  if (STUB_APPLE_MODE === 'add-fence' && texts.length) texts[0] += '\n~~~\ninvented code\n~~~'
  reply({ id: req.id, texts })
})
