// Splits Markdown into the plain-text pieces a machine translator should see, and
// puts the translated pieces back. Code blocks, inline code, link targets, URLs,
// file paths, list markers, headings, quotes and table pipes never reach the
// translator, so it can't mangle them. Ported from claude-code-fanyi's
// mcp/markdown.mjs (MIT; see THIRD_PARTY_NOTICES.md), with file paths masked and
// a validator added: a masked span that doesn't come back exactly once fails the
// whole block.

// The same fence boundaries protect on-device input and validate engine output.
function fenceLines(text) {
  const lines = []
  let delimiter = ''
  for (const line of text.split('\n')) {
    const content = line.replace(/^\s*(?:>\s*)*/, '')
    const opener = !delimiter && content.match(/^(?:(?:[-+*]|\d+[.)])\s+|>\s*)*(`{3,}|~{3,})/)
    const opening = !!opener && (opener[1][0] === '~' || !content.slice(opener[0].length).includes('`'))
    const fenced = opening || !!delimiter
    if (opening) delimiter = opener[1]
    else if (delimiter && content.trimEnd().startsWith(delimiter) &&
      [...content.trimEnd()].every(char => char === delimiter[0])) delimiter = ''
    lines.push({ line, fenced, opening })
  }
  return lines
}
function fences(text) {
  const blocks = []
  for (const { line, fenced, opening } of fenceLines(text)) {
    if (opening) blocks.push([])
    if (fenced) blocks.at(-1).push(line)
  }
  return blocks
}
export const keepsFences = (inputs, outputs) => inputs.length === outputs.length &&
  inputs.every((text, i) => JSON.stringify(fences(text)) === JSON.stringify(fences(outputs[i])))

// Leading list markers, task boxes, heading hashes and quote marks, repeated (a quoted list)
const PREFIX = /^(?:\s*(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|#{1,6}\s+|>\s?))*/
// Inline code, a link's target, a bare URL, a path that starts with / ~/ ./ ../,
// or a relative path ending in a file name with an extension (`src/server.mjs`).
const PROTECTED = new RegExp([
  /`[^`\n]+`/.source,
  /\]\([^)\s]+\)/.source,
  /https?:\/\/[^\s)>\]]+/.source,
  /(?<![\w/.~-])(?:~|\.{1,2})?\/[\w.@-]+(?:\/[\w.@-]+)*/.source,
  /(?<![\w/.~-])[\w@-][\w.@-]*(?:\/[\w.@-]+)*\/[\w@-]+\.[A-Za-z]\w*/.source,
].join('|'), 'g')
// Bare identifiers in developer instructions can also be recognized by their
// casing or underscores. Inline code is already covered by PROTECTED.
const IDENTIFIER = /\b(?:[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+|[A-Za-z]*[a-z][A-Z][A-Za-z0-9]*|[A-Z]{2,}[a-z][A-Za-z0-9]*)\b/
const SEND_PROTECTED = new RegExp(PROTECTED.source + '|' + IDENTIFIER.source, 'g')
const HAS_LETTER = /\p{L}/u

// The protected spans of prose outside fences, as the text a reader copies: inline
// code without its backticks, a link's target without its brackets, no trailing period.
function spans(text, pattern) {
  const found = []
  for (const { line, fenced } of fenceLines(text)) {
    if (fenced) continue
    for (const [m] of line.matchAll(pattern)) {
      const span = m.startsWith('`') ? m.slice(1, -1) : m.startsWith('](') ? m.slice(2, -1) : m.replace(/[.,;:!?]+$/, '')
      if (span) found.push(span)
    }
  }
  return found
}
const occurrences = (text, span) => text.split(span).length - 1

// Every protected span of each input appears in its output as often, with the same text.
export const keepsSpans = (inputs, outputs, includeIdentifiers = false) => inputs.length === outputs.length &&
  inputs.every((text, i) => {
    const wanted = spans(text, includeIdentifiers ? SEND_PROTECTED : PROTECTED)
    if (includeIdentifiers) {
      // A sent path or identifier must be a whole span: src/app.jsx contains
      // src/app.js as a substring but names a different file.
      const actual = spans(outputs[i], SEND_PROTECTED)
      // Added or dropped backticks are fine. A literal like `npm test`
      // can also appear in ordinary prose, outside any other protected span.
      const prose = fenceLines(outputs[i]).filter(line => !line.fenced)
        .map(({ line }) => line.replace(SEND_PROTECTED, ' ')).join('\n')
      return wanted.every(span => {
        const marked = actual.filter(s => s === span).length
        const parts = text.includes('`' + span + '`') ? prose.split(span) : []
        const plain = parts.slice(1).filter((tail, n) => !/^\w/.test(tail) && !/\w$/.test(parts[n])).length
        return marked + plain >= wanted.filter(s => s === span).length
      })
    }
    return wanted.every(span => occurrences(outputs[i], span) >= wanted.filter(s => s === span).length)
  })
// Placeholders survive Apple Translation unchanged in every form fanyi tried; ⟦ ⟧ never occur in prose.
const placeholder = i => `⟦${i}⟧`
const PLACEHOLDER = /⟦\s*(\d+)\s*⟧/g

// Every masked span exactly once, and nothing else that looks like one.
const keepsMask = (out, kept) => {
  const seen = [...out.matchAll(PLACEHOLDER)].map(m => Number(m[1])).sort((a, b) => a - b)
  return seen.length === kept.length && seen.every((n, i) => n === i)
}

// `segments` go to the translator; `rebuild(translated)` returns the Markdown, or
// null when a translated segment lost, doubled or invented a masked span.
// `keep`, a global RegExp, masks more prose words (the kept terms) the same way.
export function splitMarkdown(text, { keep } = {}) {
  const segments = []
  // Each output line is a list of literal strings and segment references
  const lines = []

  // Adds a piece of prose as a segment, its protected spans swapped for placeholders
  const prose = s => {
    const kept = []
    const mask = m => {
      kept.push(m)
      return placeholder(kept.length - 1)
    }
    // A placeholder has no letters, so the kept terms can't match inside one.
    let masked = s.replace(PROTECTED, mask)
    if (keep) masked = masked.replace(keep, mask)
    if (!HAS_LETTER.test(masked.replace(PLACEHOLDER, ''))) return { literal: s }
    // Keep the surrounding spaces outside the segment; translators trim them
    const [, lead, body, trail] = masked.match(/^(\s*)([\s\S]*?)(\s*)$/)
    segments.push(body)
    return { segment: segments.length - 1, lead, trail, kept }
  }

  for (const { line, fenced } of fenceLines(text)) {
    if (fenced) {
      lines.push([{ literal: line }])
      continue
    }
    // A table row: each cell is translated on its own, the pipes kept
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.split('|')
      lines.push(cells.flatMap((cell, i) => (i ? [{ literal: '|' }, prose(cell)] : [prose(cell)])))
      continue
    }
    const prefix = line.match(PREFIX)[0]
    lines.push([{ literal: prefix }, prose(line.slice(prefix.length))])
  }

  const rebuild = translated => {
    const parts = lines.flat().filter(p => !('literal' in p))
    if (parts.some(p => typeof translated[p.segment] !== 'string' || !keepsMask(translated[p.segment], p.kept))) return null
    return lines
      .map(line => line
        .map(p => ('literal' in p ? p.literal : p.lead + translated[p.segment].replace(PLACEHOLDER, (_, i) => p.kept[Number(i)]).trim() + p.trail))
        .join(''))
      .join('\n')
  }

  return { segments, rebuild }
}

// For an LLM's second try: each code block and protected span becomes a placeholder
// the model can't change. `restore(out)` puts them back, or gives null when one
// didn't come back exactly once. `isCodeOnly` (explain simply) masks code blocks only.
export function maskProtected(text, { isCodeOnly = false, includeIdentifiers = false } = {}) {
  const kept = []
  const keep = m => { kept.push(m); return placeholder(kept.length - 1) }
  const lines = []
  let block = null
  for (const { line, fenced } of fenceLines(text)) {
    if (!fenced) { block = null; lines.push(isCodeOnly ? line : line.replace(includeIdentifiers ? SEND_PROTECTED : PROTECTED, keep)); continue }
    if (block) { block.push(line); continue }
    block = [line]
    lines.push(keep(block))
  }
  const masked = lines.join('\n')
  const restore = out => keepsMask(out, kept)
    ? out.replace(PLACEHOLDER, (_, i) => (Array.isArray(kept[i]) ? kept[i].join('\n') : kept[i]))
    : null
  return { masked, restore }
}
