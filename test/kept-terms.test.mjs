import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keptTerms } from '../server/kept-terms.mjs'
import { splitMarkdown } from '../server/markdown.mjs'

const masked = text => splitMarkdown(text, { keep: keptTerms('he') }).segments.join(' | ')

test('kept terms are masked whole, in any case, with a plural', () => {
  assert.equal(masked('The Hooks call the API through a pull request.'), 'The ⟦0⟧ call the ⟦1⟧ through a ⟦2⟧.')
  assert.equal(masked('Two commits and one webhook.'), 'Two ⟦0⟧ and one ⟦1⟧.')
})

test('kept terms never match inside a longer word or an everyday verb form', () => {
  for (const text of ['The prefix is in the CIA report.', 'A pre-hook and hooked fish.', 'She committed the change.']) assert.equal(masked(text), text)
})

test('kept terms sit beside the code masks, each restored in place', () => {
  const split = splitMarkdown('The hook in `src/a.ts` calls the API.', { keep: keptTerms('he') })
  assert.deepEqual(split.segments, ['The ⟦1⟧ in ⟦0⟧ calls the ⟦2⟧.'])
  assert.equal(split.rebuild(['ה-⟦1⟧ ב-⟦0⟧ קורא ל-⟦2⟧.']), 'ה-hook ב-`src/a.ts` קורא ל-API.')
})

test('without kept terms the prose is untouched', () => {
  assert.deepEqual(splitMarkdown('The hook runs.').segments, ['The hook runs.'])
})
