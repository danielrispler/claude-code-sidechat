// Stands in for the daemon candidate a bridge starts, to fail a startup.
// Each start appends its pid to $STUB_DAEMON_LOG. STUB_DAEMON_MODE:
// `hang-once`: the first start never gets ready, later ones are the real daemon;
// `crash`: every start exits 1 at once.
import { appendFileSync, readFileSync } from 'node:fs'
const log = process.env.STUB_DAEMON_LOG
appendFileSync(log, `${process.pid}\n`)
const starts = readFileSync(log, 'utf8').split('\n').filter(Boolean).length
if (process.env.STUB_DAEMON_MODE === 'crash') process.exit(1)
if (starts === 1) setInterval(() => {}, 1000)
else await import('../server/daemon.mjs')
