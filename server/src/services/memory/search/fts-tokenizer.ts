/// <reference path="../../../types/wink-porter2-stemmer.d.ts" />
/**
 * Word splitting for the memory keyword index.
 *
 * The FTS tables use SQLite's `unicode61`, which takes a whole run of Chinese as
 * one word. So the text is split here first, the same way when it is indexed and
 * when it is searched:
 *   - letters: lowercased, one word per run; digits: a word of their own, so
 *     "GPT4", "gpt-4" and "GPT 4" are the same two words. The "v" of "v1.6" goes.
 *   - English: down to the stem, so "release" and "releasing" are the same word.
 *   - Chinese, Japanese and Korean: every two neighbouring characters
 *     ("进京证" → "进京 京证"), a lone character on its own.
 */
import stem from 'wink-porter2-stemmer'

const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Hangul}'
const IS_CJK = new RegExp(`^[${CJK}]`, 'u')
const RUNS = new RegExp(`[${CJK}]+|\\p{N}+|(?:(?![${CJK}])[\\p{L}\\p{M}])+`, 'gu')
/** Pieces of a query: a CJK run, or other characters held together by ". - _" as in "1.6.21". */
const TERMS = new RegExp(`[${CJK}]+|(?:(?![${CJK}])[\\p{L}\\p{N}\\p{M}._-])+`, 'gu')
/** Shorter words match exactly: as a prefix, "pr" would find "process" and "project". */
const MIN_PREFIX_LENGTH = 4
/** Shorter ones are left alone: the stem of "iOS" would be "io". */
const ENGLISH_WORD = /^[a-z]{4,}$/

function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/(?<![\p{L}\p{N}])v(?=\p{N})/gu, '')
}

function pairs(run: string): string[] {
  const chars = [...run]
  if (chars.length === 1) return chars
  return chars.slice(1).map((char, i) => chars[i]! + char)
}

/** The words of a text, in order. */
export function tokenizeForFts(text: string): string[] {
  return (normalize(text).match(RUNS) ?? []).flatMap((run) => {
    if (IS_CJK.test(run)) return pairs(run)
    return [ENGLISH_WORD.test(run) ? stem(run) : run]
  })
}

/** What the FTS tables store for a text. */
export function toFtsText(text: string): string {
  return tokenizeForFts(text).join(' ')
}

const quote = (words: string[]): string => `"${words.join(' ')}"`

/**
 * The FTS5 expressions for one unquoted piece of a query. Words joined by ". - _"
 * must be neighbours, so "1.6.21" does not find every "21"; a plain word also
 * matches as a prefix ("auth" finds "authentication").
 */
function termExpressions(piece: string): string[] {
  return (normalize(piece).match(TERMS) ?? []).flatMap((term) => {
    const words = tokenizeForFts(term)
    if (words.length === 0) return []
    if (IS_CJK.test(term)) return words[0]!.length === 1 ? [`${quote(words)}*`] : words.map((word) => quote([word]))
    const prefix = words.length === 1 && words[0]!.length >= MIN_PREFIX_LENGTH && !/\p{N}/u.test(words[0]!)
    return [prefix ? `${quote(words)}*` : quote(words)]
  })
}

/**
 * Turn a user or model query into an FTS5 expression, where any word may match or
 * all of them have to. Quoted phrases stay together and a leading "-" excludes.
 * Null when nothing is left to look for.
 */
export function buildFtsQuery(query: string, words: 'any' | 'all' = 'any'): string | null {
  const wanted = new Set<string>()
  const excluded = new Set<string>()
  for (const [, minus, phrase, piece] of query.matchAll(/(-(?!-))?(?:"([^"]*)"?|([^\s"]+))/g)) {
    const target = minus ? excluded : wanted
    if (phrase !== undefined) {
      const phraseWords = tokenizeForFts(phrase)
      if (phraseWords.length > 0) target.add(quote(phraseWords))
    } else {
      for (const expression of termExpressions(piece!)) target.add(expression)
    }
  }
  if (wanted.size === 0) return null
  const included = [...wanted].join(words === 'any' ? ' OR ' : ' AND ')
  return excluded.size === 0 ? included : `(${included}) NOT (${[...excluded].join(' OR ')})`
}
