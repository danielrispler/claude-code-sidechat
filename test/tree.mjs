// Stand-in for a helper the server spawns (Apple helper, CLI engine, Investigate):
// it starts a grandchild, records both pids in $SIDECHAT_TREE_PIDS, then idles.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
writeFileSync(process.env.SIDECHAT_TREE_PIDS, JSON.stringify({ child: process.pid, grandchild: grandchild.pid }))
setInterval(() => {}, 1000)
