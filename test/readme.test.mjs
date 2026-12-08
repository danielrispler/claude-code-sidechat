import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const readme = read('README.md')

test('the manifest is v1.1.0 and its descriptions stay English', () => {
  assert.equal(JSON.parse(read('.claude-plugin/plugin.json')).version, '1.1.0')
  for (const file of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json']) assert.match(read(file), /A side window for a live Claude Code session/)
})

test('the README states what shipped, how to start, and what is sent and stored', () => {
  assert.doesNotMatch(readme, /early prototype|in development/i)
  assert.match(readme, /v1 and v1\.1/)
  for (const feature of ['Mirror', 'Fast', 'Smart', 'Ask', 'Investigate', 'session tabs', 'Auto-mirror', 'engine profiles', 'CLI profiles']) assert.ok(readme.toLowerCase().includes(feature.toLowerCase()), feature)
  assert.match(readme, /Other…/)
  for (const heading of ['## Quick start', '## What Sidechat runs, sends and stores']) assert.ok(readme.includes(heading), heading)
  assert.match(readme, /keys\.json/)
})

test('the README screenshot and the research note are committed', () => {
  const shot = readme.match(/!\[[^\]]*\]\(([^)]+)\)/)
  assert.ok(shot && existsSync(new URL(`../${shot[1]}`, import.meta.url)), 'a screenshot that exists')
  assert.ok(existsSync(new URL('../docs/sidechat/research/global-reach-research.md', import.meta.url)))
})
