// Kept terms: technical words Fast leaves in English, the way developers say
// them, instead of letting on-device translation render them literally. One
// shared list serves every target language; `keptTerms(code)` is where a
// language-specific list would go.

const SHARED = [
  'hook', 'commit', 'rebase', 'pull request', 'PR', 'repo', 'worktree', 'diff',
  'endpoint', 'API', 'fallback', 'subagent', 'plugin', 'daemon', 'frontend', 'backend', 'runtime',
  'callback', 'async', 'regex', 'schema', 'timeout', 'payload', 'middleware',
  'linter', 'CI', 'stack trace', 'hotfix', 'webhook', 'cron', 'JSON', 'CLI',
]

// Nouns only: a verb kept in English (re-renders, deployed) reads worse in the
// translated sentence than its literal translation, and the translator drops
// more of them. A term matches whole, in any case, with an optional plural.
const pattern = terms => new RegExp(
  `(?<![\\w-])(?:${terms.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')).join('|')})(?:s|es)?(?![\\w-])`,
  'gi',
)
const SHARED_PATTERN = pattern(SHARED)

export const keptTerms = () => SHARED_PATTERN
