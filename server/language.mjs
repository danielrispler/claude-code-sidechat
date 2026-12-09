// The target language (SPEC: Window, direction and security): codes and names,
// native or English, normalize to a code; direction follows from it.

// [code, native name, English name, ...other spellings], in the picker's order.
const TABLE = [
  ['en', 'English', 'English'],
  ['he', 'עברית', 'Hebrew', 'iw'],
  ['ar', 'العربية', 'Arabic', 'عربي'],
  ['fa', 'فارسی', 'Persian', 'farsi'],
  ['ur', 'اردو', 'Urdu'],
  ['zh', '中文', 'Chinese', 'mandarin', '汉语', '漢語'],
  ['ja', '日本語', 'Japanese'],
  ['ko', '한국어', 'Korean'],
  ['es', 'Español', 'Spanish', 'castellano'],
  ['de', 'Deutsch', 'German'],
  ['fr', 'Français', 'French'],
  ['it', 'Italiano', 'Italian'],
  ['pt', 'Português', 'Portuguese'],
  ['nl', 'Nederlands', 'Dutch'],
  ['pl', 'Polski', 'Polish'],
  ['ru', 'Русский', 'Russian'],
  ['uk', 'Українська', 'Ukrainian'],
  ['tr', 'Türkçe', 'Turkish'],
  ['el', 'Ελληνικά', 'Greek'],
  ['hi', 'हिन्दी', 'Hindi'],
  ['bn', 'বাংলা', 'Bengali'],
  ['th', 'ไทย', 'Thai'],
  ['vi', 'Tiếng Việt', 'Vietnamese'],
  ['id', 'Bahasa Indonesia', 'Indonesian'],
  ['yi', 'ייִדיש', 'Yiddish', 'יידיש'],
  ['ps', 'پښتو', 'Pashto'],
  ['sd', 'سنڌي', 'Sindhi'],
  ['dv', 'ދިވެހި', 'Dhivehi', 'divehi', 'maldivian'],
  ['ckb', 'کوردیی ناوەندی', 'Central Kurdish', 'sorani', 'کوردی'],
]
const RTL = new Set(['he', 'ar', 'fa', 'ur', 'yi', 'ps', 'sd', 'dv', 'ckb'])
const fold = s => s.normalize('NFC').trim().toLowerCase()
const CODES = new Map(TABLE.flatMap(([code, ...names]) => [code, ...names].map(n => [fold(n), code])))

export const LANGUAGES = TABLE.map(([code, native]) => ({ code, native }))

// A known code or name to its code; anything else is kept as typed, for the engine
// to read. A region tag (he-IL) is dropped only where it says nothing the engine
// needs: zh-TW and pt-BR stay as typed.
export const normalizeLanguage = typed => {
  const folded = fold(typed)
  const base = CODES.get(folded.match(/^([a-z]{2,3})[-_][a-z0-9-]+$/)?.[1])
  return CODES.get(folded) ?? (RTL.has(base) || base === 'en' ? base : typed.trim())
}
// One short line: it goes into the engines' instructions.
export const isLanguage = v => typeof v === 'string' && v.trim() !== '' && v.length <= 60 && !/[\p{Cc}\u2028\u2029]/u.test(v)

// `dir` is undefined for a language we don't know: the text decides (directionOf).
export const targetOf = language => {
  const row = TABLE.find(([code]) => code === language)
  return row ? { code: language, name: row[2], dir: RTL.has(language) ? 'rtl' : 'ltr' } : { name: language }
}

const RTL_LETTER = /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u
// The share of strong right-to-left letters outside code, never the first character.
const shareDirection = text => {
  const letters = text.replace(/```[\s\S]*?(```|$)|`[^`\n]*`/g, '').match(/\p{L}/gu) ?? []
  return letters.filter(c => RTL_LETTER.test(c)).length * 2 > letters.length ? 'rtl' : 'ltr'
}
export const directionOf = (target, text) => target.dir ?? shareDirection(text)

// Window packs distinguish regional scripts even when the engine has no normalized code.
// A saved language picks the pack named by its tag (zh-TW, or zh_TW as typed); a bare zh or pt picks its region's.
const PACK_ALIASES = new Map([['zh', 'zh-cn'], ['pt', 'pt-br']])
export const packLanguage = language => {
  const tag = fold(language).replaceAll('_', '-')
  return PACK_ALIASES.get(tag) ?? tag
}
