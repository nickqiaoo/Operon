import { describe, expect, it } from 'vitest'
import { CONFIRMATIONS_POLICY } from './confirmations.ts'

/** Shortening the text must not move an action to another mode or drop it. */
const [, handOff, always, preApproved, none] = CONFIRMATIONS_POLICY.split(/^## (?=\d)/mu)

describe('the confirmation policy', () => {
  it.each([
    [
      'hand-off',
      handOff,
      [/credential/, /security warning/, /paywall/, /trading/, /transferring money/, /gambling/, /eligibility/],
    ],
    [
      'always confirm',
      always,
      [
        /CAPTCHA/,
        /Delete permanently/,
        /Terms of Service/,
        /unrecognized source/,
        /API keys/,
        /OAuth/,
        /VPN/,
        /OS security/,
      ],
    ],
    [
      'pre-approval',
      preApproved,
      [
        /Vague asks/,
        /payment method/,
        /ordinary account/,
        /theme/,
        /recoverable/,
        /Log in/,
        /camera/,
        /age verification/,
        /are you sure/,
        /subscribe/,
        /upload/,
        /official source/,
        /cloud files/,
        /specific data/,
        /specific destination/,
        /high-impact communication/,
        /spending limit/,
        /expected taxes, mandatory fees, standard shipping/,
      ],
    ],
    [
      'no confirmation',
      none,
      [
        /searching/,
        /low-impact communication/,
        /Likes/,
        /downloads/,
        /cookie/,
        /Updating installed/,
        /Permission changes/,
        /not listed/,
      ],
    ],
  ])('%s', (_mode, section, rules) => {
    for (const rule of rules) expect(section).toMatch(rule)
  })

  it('takes permission only from the user, and counts typing as transmission', () => {
    expect(CONFIRMATIONS_POLICY).toMatch(/Permission\*\* comes only from what the user typed/)
    expect(CONFIRMATIONS_POLICY).toMatch(/Typing sensitive data into a form counts/)
  })

  it('covers pages as well as apps', () => {
    expect(CONFIRMATIONS_POLICY).toMatch(/in an app or a browser/)
    expect(CONFIRMATIONS_POLICY).toMatch(/a tool a page provides/)
  })

  it('stays short: it is in the context of every conversation that uses an app or a page', () => {
    expect(CONFIRMATIONS_POLICY.length).toBeLessThan(5_600)
  })
})
