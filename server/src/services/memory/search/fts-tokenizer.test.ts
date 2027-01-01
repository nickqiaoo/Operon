import Database from 'better-sqlite3'
import { describe, expect, it } from 'vitest'
import { buildFtsQuery, tokenizeForFts } from './fts-tokenizer.js'

describe('tokenizeForFts', () => {
  it('splits letters from digits and lowercases', () => {
    expect(tokenizeForFts('GPT4 and gpt-4')).toEqual(['gpt', '4', 'and', 'gpt', '4'])
    expect(tokenizeForFts('v1.6.21')).toEqual(['1', '6', '21'])
    expect(tokenizeForFts('RTX5080')).toEqual(['rtx', '5080'])
  })

  it('takes English words down to their stem, short ones and other languages as they are', () => {
    expect(new Set(tokenizeForFts('Release releases releasing released'))).toEqual(new Set(['releas']))
    expect(tokenizeForFts('deploy deployment memory memories')).toEqual(['deploy', 'deploy', 'memori', 'memori'])
    expect(tokenizeForFts('iOS CIs größer')).toEqual(['ios', 'cis', 'größer'])
  })

  it('takes Chinese as neighbouring pairs, a lone character on its own', () => {
    expect(tokenizeForFts('进京证')).toEqual(['进京', '京证'])
    expect(tokenizeForFts('用 pnpm 吧')).toEqual(['用', 'pnpm', '吧'])
  })

  it('separates languages that touch', () => {
    expect(tokenizeForFts('升级iOS版本')).toEqual(['升级', 'ios', '版本'])
  })

  it('folds full-width characters', () => {
    expect(tokenizeForFts('ＡＢＣ１２')).toEqual(['abc', '12'])
  })
})

describe('buildFtsQuery', () => {
  it('matches any word by default, long plain words as a prefix', () => {
    expect(buildFtsQuery('deploy pr')).toBe('"deploy"* OR "pr"')
    expect(buildFtsQuery('deploy pr', 'all')).toBe('"deploy"* AND "pr"')
    expect(buildFtsQuery('releasing apps')).toBe('"releas"* OR "app"')
  })

  it('keeps the parts of a version or a name together', () => {
    expect(buildFtsQuery('v1.6.21')).toBe('"1 6 21"')
    expect(buildFtsQuery('mem0-eval')).toBe('"mem 0 eval"')
    expect(buildFtsQuery('src/lib')).toBe('"src" OR "lib"')
  })

  it('finds two-character Chinese words, and a lone character at the start of a pair', () => {
    expect(buildFtsQuery('发版')).toBe('"发版"')
    expect(buildFtsQuery('证')).toBe('"证"*')
  })

  it('keeps a quoted phrase together and excludes words after a minus', () => {
    expect(buildFtsQuery('"dark mode" -ios')).toBe('("dark mode") NOT ("ios")')
    // A command-line flag is not an exclusion.
    expect(buildFtsQuery('--branch')).toBe('"branch"*')
  })

  it('returns null when nothing is left to look for', () => {
    expect(buildFtsQuery('  ?! ')).toBeNull()
    expect(buildFtsQuery('-ios')).toBeNull()
  })

  it('gives SQLite a valid expression whatever the user types', () => {
    const db = new Database(':memory:')
    db.exec(`CREATE VIRTUAL TABLE t USING fts5(entry, tokenize = 'unicode61')`)
    const match = db.prepare('SELECT count(*) AS n FROM t WHERE t MATCH ?')
    const queries = [`foo" OR (bar`, `a AND NOT`, `col:value*`, `"unclosed`, `-"a" b`, `NEAR(a b)`, `用"户`, `^x + y`]
    for (const query of queries) {
      for (const words of ['any', 'all'] as const) {
        const expression = buildFtsQuery(query, words)
        expect(expression).not.toBeNull()
        expect(() => match.get(expression)).not.toThrow()
      }
    }
  })
})
