// Attachment leases (SPEC #19: Heartbeats). A healthy bridge renews its
// attachment's lease every heartbeat. A broken connection, or two missed
// heartbeats, marks the attachment Reconnecting; it then has a grace to
// recover over a new authenticated connection, after which it expires exactly
// once. Each connection is numbered: a heartbeat or disconnect from a
// replaced connection can neither revive nor end its replacement. A tick that
// comes far too late means the daemon itself was not running (system sleep):
// nobody could be heard, so every attachment gets a fresh lease or grace.
//
// `onChange(tab, state)` hears 'live', 'reconnecting' and 'expired'; time comes
// from `now`, and the daemon calls `tick()` every heartbeat.

export const HEARTBEAT_MS = 5000
export const GRACE_MS = 30_000
// What the bridge and the daemon use: the defaults, unless a test shortens them.
export const heartbeatMs = Number(process.env.SIDECHAT_HEARTBEAT_MS) || HEARTBEAT_MS
export const graceMs = Number(process.env.SIDECHAT_GRACE_MS) || GRACE_MS

export function createLeases({ now = Date.now, heartbeatMs = HEARTBEAT_MS, graceMs = GRACE_MS, onChange = () => {} } = {}) {
  const leases = new Map() // tab -> { connection, state, heardAt, graceUntil }
  let lastTick = now()

  const reconnecting = (tab, lease) => {
    lease.state = 'reconnecting'
    lease.graceUntil = now() + graceMs
    onChange(tab, 'reconnecting')
  }
  const live = (tab, lease) => {
    lease.heardAt = now()
    if (lease.state === 'live') return
    lease.state = 'live'
    onChange(tab, 'live')
  }
  const current = (tab, connection) => {
    const lease = leases.get(tab)
    return lease?.connection === connection ? lease : undefined
  }

  return {
    // A new attachment's first connection: its number.
    open(tab) {
      leases.set(tab, { connection: 1, state: 'live', heardAt: now(), graceUntil: undefined })
      return 1
    },
    // A heartbeat on connection number `connection`.
    heard(tab, connection) {
      const lease = current(tab, connection)
      if (lease) live(tab, lease)
    },
    // Connection number `connection` closed.
    broke(tab, connection) {
      const lease = current(tab, connection)
      if (lease?.state === 'live') reconnecting(tab, lease)
    },
    // The same attachment proved itself on a new connection: its number, or
    // undefined when it has no lease (ended, expired or never here).
    resume(tab) {
      const lease = leases.get(tab)
      if (!lease) return undefined
      lease.connection++
      live(tab, lease)
      return lease.connection
    },
    isCurrent: (tab, connection) => current(tab, connection) !== undefined,
    // True only the first time: whoever gets true ends the attachment.
    end: tab => leases.delete(tab),
    has: tab => leases.has(tab),
    get size() { return leases.size },
    tick() {
      const t = now()
      const gap = t - lastTick
      lastTick = t
      const woke = gap > 2 * heartbeatMs || gap < 0
      for (const [tab, lease] of [...leases]) {
        if (woke) {
          if (lease.state === 'live') lease.heardAt = t
          else lease.graceUntil = t + graceMs
        } else if (lease.state === 'live' && t - lease.heardAt > 2 * heartbeatMs) reconnecting(tab, lease)
        else if (lease.state === 'reconnecting' && t >= lease.graceUntil) {
          leases.delete(tab)
          onChange(tab, 'expired')
        }
      }
    },
  }
}
