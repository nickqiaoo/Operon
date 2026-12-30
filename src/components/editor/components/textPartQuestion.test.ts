import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { textPartQuestion, textPartQuestionAnswer } from './textPartQuestion'

type Part = UIMessage['parts'][number]

const text = (value: string, runtime?: Record<string, unknown>): Part => ({
  type: 'text',
  text: value,
  ...(runtime
    ? { providerMetadata: { runtime } as NonNullable<Extract<Part, { type: 'text' }>['providerMetadata']> }
    : {}),
})
const one = [{ title: 'Which?', options: ['A', 'B'] }]
const several = [
  { title: 'Which?', options: ['A'] },
  { title: 'Why?', options: [] },
]
const asked = text('Which?\n- A\n- B', { phase: 'final_answer', questions: one })
const closing = text('Pick one and I will start.', { phase: 'final_answer' })
const progress = text('Reading the code.', { phase: 'commentary' })

describe('textPartQuestion', () => {
  it('moves the form onto the closing answer and hides the question', () => {
    const parts = [progress, asked, closing]
    expect(textPartQuestion(parts, 0)).toBeUndefined()
    expect(textPartQuestion(parts, 1)).toEqual({ hidden: true })
    expect(textPartQuestion(parts, 2)).toEqual({
      hidden: false,
      text: 'Pick one and I will start.',
      questions: one,
      sourceIndex: 1,
    })
  })

  it('shows the title and form while no closing answer has come', () => {
    expect(textPartQuestion([asked, progress], 0)).toEqual({
      hidden: false,
      text: 'Which?',
      questions: one,
      sourceIndex: 0,
    })
    expect(textPartQuestion([asked, progress], 1)).toBeUndefined()
  })

  it('shows no text of its own for several questions', () => {
    const part = text('Which?\nWhy?', { phase: 'final_answer', questions: several })
    expect(textPartQuestion([part], 0)).toEqual({ hidden: false, text: '', questions: several, sourceIndex: 0 })
  })

  it('leaves replies without a question alone', () => {
    expect(textPartQuestion([text('Hello')], 0)).toBeUndefined()
    expect(textPartQuestion([closing], 0)).toBeUndefined()
  })

  it('gives each question only its own closing answer', () => {
    const parts = [asked, closing, closing]
    expect(textPartQuestion(parts, 1)).toMatchObject({ questions: one })
    expect(textPartQuestion(parts, 2)).toBeUndefined()
  })
})

const answer: Part = { type: 'data-injected-input', data: { id: 'reply-1', text: 'B' } }

describe('answers received during the turn', () => {
  it('keeps an answered question in place when the turn closes', () => {
    const parts = [asked, answer, progress, closing]
    expect(textPartQuestion(parts, 0)).toMatchObject({ hidden: false, sourceIndex: 0 })
    expect(textPartQuestion(parts, 3)).toBeUndefined()
    expect(textPartQuestionAnswer(parts, 0)).toBe('B')
  })

  it("does not take a dispatched agent's result for the user's answer", () => {
    const result: Part = {
      type: 'data-injected-input',
      data: {
        id: 'external-result-1',
        text: '[External Agent Result]\n<external-agent-result>\n<agent-type>codex</agent-type>\n<status>completed</status>\n<result>B</result>\n</external-agent-result>',
      },
    }
    expect(textPartQuestionAnswer([asked, result], 0)).toBeUndefined()
    expect(textPartQuestionAnswer([asked, result, answer], 0)).toBe('B')
    expect(textPartQuestion([asked, result, closing], 0)).toEqual({ hidden: true })
  })

  it('does not use an answer received before the question', () => {
    expect(textPartQuestionAnswer([answer, asked, closing], 1)).toBeUndefined()
  })

  it('does not give an earlier question the answer to a later one', () => {
    const parts = [asked, progress, asked, answer]
    expect(textPartQuestionAnswer(parts, 0)).toBeUndefined()
    expect(textPartQuestionAnswer(parts, 2)).toBe('B')
  })
})
