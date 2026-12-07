// A helper that ignores SIGTERM, so an owner killing its tree waits out the
// grace period before SIGKILL: long enough to watch a daemon drain.
process.on('SIGTERM', () => {})
setInterval(() => {}, 1000)
