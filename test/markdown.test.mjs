import assert from 'node:assert/strict'
import test from 'node:test'
import { keepsSpans, maskProtected } from '../server/markdown.mjs'

test('keepsSpans passes when every path, inline code and URL comes back as written', () => {
  const input = 'Edit `parseArgs` in src/cli.mjs, then see https://example.com/docs and ~/notes.'
  assert.equal(keepsSpans([input], ['ערוך את `parseArgs` ב-src/cli.mjs, ואז ראה https://example.com/docs ו-~/notes.']), true)
})

test('keepsSpans treats added or dropped backticks as no change', () => {
  assert.equal(keepsSpans(['Open src/cli.mjs and run `npm test`.'], ['פתח את `src/cli.mjs` והרץ npm test.']), true)
})

test('a Send keeps the backticks of inline code it was written with', () => {
  const send = (input, output) => keepsSpans([input], [output], true)
  assert.equal(send('Run `npm test` and call `parseArgs`.', 'הרץ `npm test` וקרא ל-`parseArgs`.'), true)
  assert.equal(send('Run `npm test`.', 'הרץ npm test.'), false)
  assert.equal(send('Call `parseArgs`.', 'קרא ל-parseArgs.'), false)
  assert.equal(send('Open src/cli.mjs.', 'פתח את `src/cli.mjs`.'), true)
})

test('keepsSpans fails when a path or inline code changed', () => {
  assert.equal(keepsSpans(['Open src/cli.mjs.'], ['פתח את src/קובץ.mjs.']), false)
  assert.equal(keepsSpans(['Call `parseArgs`.'], ['קרא ל-`parse_args`.']), false)
})

test('keepsSpans counts a repeated span', () => {
  assert.equal(keepsSpans(['Both `a.js` and `a.js`.'], ['שניהם `a.js`.']), false)
})

test('maskProtected hides code blocks and protected spans, and restores them', () => {
  const text = 'Run `npm test` in src/cli.mjs:\n```sh\necho ok\n```\nDone.'
  const { masked, restore } = maskProtected(text)
  assert.ok(!/npm test|src\/cli\.mjs|echo ok/.test(masked), masked)
  const translated = masked.replace('Run', 'הרץ').replace('Done.', 'סיום.')
  assert.equal(restore(translated), 'הרץ `npm test` in src/cli.mjs:\n```sh\necho ok\n```\nסיום.')
})

test('maskProtected gives null when a placeholder is lost or doubled', () => {
  const { masked, restore } = maskProtected('See `a` and `b`.')
  assert.equal(restore(masked.replace(/⟦1⟧/, '')), null)
  assert.equal(restore(masked + ' ⟦0⟧'), null)
})

test('maskProtected for explain simply hides only code blocks', () => {
  const { masked, restore } = maskProtected('See src/cli.mjs:\n```sh\necho ok\n```', { isCodeOnly: true })
  assert.equal(masked, 'See src/cli.mjs:\n⟦0⟧')
  assert.equal(restore('ראה:\n⟦0⟧'), 'ראה:\n```sh\necho ok\n```')
})
