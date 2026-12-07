// A browser launcher that opens nothing: it records the URL it was given in
// $SIDECHAT_LAUNCH_LOG and exits 0, as a launcher that opened a window would.
import { appendFileSync } from 'node:fs'
appendFileSync(process.env.SIDECHAT_LAUNCH_LOG, `${process.argv[2]}\n`)
