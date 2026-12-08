// Attachment leases (SPEC #19: Heartbeats), on a clock the test moves: a bridge
// renews its lease every heartbeat; two missed heartbeats or a broken
// connection mark Reconnecting, and the grace after that ends it exactly once.
import assert from 'node:assert/strict'
import test from 'node:test'
import { createLeases } from '../server/lease.mjs'

const HEARTBEAT = 5000
const GRACE = 30_000

// Leases on a fake clock; `pass(ms)` moves it in heartbeat ticks, as the daemon's timer does.
function fixture() {
  let time = 1_000_000
  const changes = []
  const leases = createLeases({ now: () => time, heartbeatMs: HEARTBEAT, graceMs: GRACE, onChange: (tab, state) => changes.push([tab, state]) })
  const pass = ms => {
    for (let left = ms; left > 0; left -= HEARTBEAT) {
      time += Math.min(HEARTBEAT, left)
      leases.tick()
    }
  }
  return { leases, changes, pass, jump: ms => { time += ms; leases.tick() } }
}

test('two missed heartbeats mark Reconnecting; 30 further seconds without recovery end it exactly once', () => {
  const { leases, changes, pass } = fixture()
  leases.open('a')
  pass(2 * HEARTBEAT)
  assert.deepEqual(changes, [], 'one missed heartbeat is not enough')
  pass(HEARTBEAT)
  assert.deepEqual(changes, [['a', 'reconnecting']])
  pass(GRACE - HEARTBEAT)
  assert.deepEqual(changes, [['a', 'reconnecting']], 'still in its grace')
  pass(HEARTBEAT)
  assert.deepEqual(changes, [['a', 'reconnecting'], ['a', 'expired']])
  pass(10 * HEARTBEAT)
  assert.equal(changes.length, 2, 'it ends once')
  assert.equal(leases.has('a'), false)
  assert.equal(leases.end('a'), false, 'nothing left to end')
})

test('a heartbeat renews the lease, even when no other traffic comes, and brings a Reconnecting one back', () => {
  const { leases, changes, pass } = fixture()
  const connection = leases.open('a')
  for (let i = 0; i < 20; i++) { pass(HEARTBEAT); leases.heard('a', connection) }
  assert.deepEqual(changes, [])
  pass(3 * HEARTBEAT)
  leases.heard('a', connection)
  assert.deepEqual(changes, [['a', 'reconnecting'], ['a', 'live']])
  pass(GRACE)
  assert.deepEqual(changes.at(-1), ['a', 'reconnecting'], 'a fresh lease, missed again')
})

test('a broken connection marks Reconnecting at once; an authenticated resume keeps the attachment', () => {
  const { leases, changes, pass } = fixture()
  const first = leases.open('a')
  leases.broke('a', first)
  assert.deepEqual(changes, [['a', 'reconnecting']])
  pass(GRACE - HEARTBEAT)
  const second = leases.resume('a')
  assert.notEqual(second, first)
  assert.deepEqual(changes.at(-1), ['a', 'live'])
  pass(HEARTBEAT * 2)
  leases.heard('a', second)
  pass(HEARTBEAT * 2)
  assert.equal(leases.has('a'), true)
  assert.equal(leases.resume('nope'), undefined, 'no lease to resume')
})

test('a delayed disconnect or heartbeat from a replaced connection can neither end nor revive the replacement', () => {
  const { leases, changes, pass } = fixture()
  const old = leases.open('a')
  const current = leases.resume('a')
  leases.broke('a', old)
  assert.deepEqual(changes, [], 'the old connection breaking leaves the new one live')
  pass(3 * HEARTBEAT)
  assert.deepEqual(changes, [['a', 'reconnecting']])
  leases.heard('a', old)
  assert.deepEqual(changes, [['a', 'reconnecting']], 'an old heartbeat revives nothing')
  assert.equal(leases.isCurrent('a', old), false)
  assert.equal(leases.isCurrent('a', current), true)
  pass(GRACE)
  assert.deepEqual(changes.at(-1), ['a', 'expired'])
  leases.heard('a', current)
  assert.deepEqual(changes.at(-1), ['a', 'expired'], 'nor does a late one after expiry')
})

test('a confirmed end bypasses the grace, once', () => {
  const { leases, changes, pass } = fixture()
  const connection = leases.open('a')
  leases.broke('a', connection)
  assert.equal(leases.end('a'), true)
  assert.equal(leases.end('a'), false)
  pass(GRACE * 2)
  assert.deepEqual(changes, [['a', 'reconnecting']], 'no expiry after the end')
})

test('after the daemon was asleep, every attachment gets a fresh grace instead of expiring', () => {
  const { leases, changes, pass, jump } = fixture()
  const a = leases.open('a')
  const b = leases.open('b')
  leases.broke('a', a)
  for (let i = 0; i < 5; i++) { pass(HEARTBEAT); leases.heard('b', b) }
  jump(60 * 60_000) // an hour asleep: no timer ran and no heartbeat could be heard
  assert.deepEqual(changes, [['a', 'reconnecting']], 'nobody expires on wake, and a live lease is not counted as missed')
  pass(3 * HEARTBEAT)
  assert.deepEqual(changes, [['a', 'reconnecting'], ['b', 'reconnecting']], 'b missed its heartbeats after waking')
  pass(GRACE - 4 * HEARTBEAT)
  assert.equal(changes.length, 2, 'a is still in its fresh grace')
  pass(HEARTBEAT)
  assert.deepEqual(changes.at(-1), ['a', 'expired'], 'a expires a full grace after waking')
})
