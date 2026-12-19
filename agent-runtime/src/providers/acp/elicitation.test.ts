import { describe, expect, it } from 'vitest'
import type * as acp from '@agentclientprotocol/sdk/unstable'
import { elicitationResponse, parseElicitationForm } from './elicitation.js'

const agyRequest = (): acp.CreateElicitationRequest => ({
  sessionId: 'sess-1',
  toolCallId: 'call_1',
  mode: 'form',
  message: 'The agent has 2 questions.',
  requestedSchema: {
    type: 'object',
    properties: {
      q1: {
        type: 'string',
        title: 'Pick a scope',
        oneOf: [
          { const: '1', title: '(Recommended) Only new 14 posts' },
          { const: '2', title: 'All 18 posts' },
        ],
      },
      q1_other: {
        type: 'string',
        title: 'Other',
        description: 'Optional free-form answer to: Pick a scope',
      },
      q2: {
        type: 'array',
        title: 'Pick tags',
        items: {
          anyOf: [
            { const: '1', title: 'Alpha, Beta' },
            { const: '2', title: 'Gamma' },
            { const: '3', title: 'Delta' },
          ],
        },
      },
      q2_other: {
        type: 'string',
        title: 'Other',
        description: 'Optional free-form answer to: Pick tags',
      },
    },
  },
})

describe('ACP form elicitation mapping', () => {
  it('folds optional *_other companions into choice questions with allowOther=true', () => {
    const form = parseElicitationForm(agyRequest())
    expect(form).not.toBeNull()
    expect(form!.input).toEqual({
      questions: [
        {
          id: 'q1',
          question: 'Pick a scope',
          header: 'Pick a scope',
          type: 'choice',
          options: [
            { label: '(Recommended) Only new 14 posts' },
            { label: 'All 18 posts' },
          ],
          multiSelect: false,
          allowOther: true,
        },
        {
          id: 'q2',
          question: 'Pick tags',
          header: 'Pick tags',
          type: 'choice',
          options: [
            { label: 'Alpha, Beta' },
            { label: 'Gamma' },
            { label: 'Delta' },
          ],
          multiSelect: true,
          allowOther: true,
        },
      ],
    })
  })

  it('maps picked option labels back to const wire values and preserves comma-containing labels', () => {
    const form = parseElicitationForm(agyRequest())!
    const result = elicitationResponse(form, {
      type: 'allow',
      updatedInput: {
        answers: {
          q1: '(Recommended) Only new 14 posts',
          q2: 'Alpha, Beta, Delta',
        },
      },
    })
    expect(result).toEqual({
      response: {
        action: 'accept',
        content: {
          q1: '1',
          q2: ['1', '3'],
        },
      },
      answers: {
        q1: '(Recommended) Only new 14 posts',
        q2: 'Alpha, Beta, Delta',
      },
    })
  })

  it('routes free-form answers into companion *_other fields', () => {
    const form = parseElicitationForm(agyRequest())!
    const result = elicitationResponse(form, {
      type: 'allow',
      updatedInput: {
        answers: {
          q1: 'Only the memory article',
          q2: 'Gamma, Custom, extra',
        },
      },
    })
    expect(result.response).toEqual({
      action: 'accept',
      content: {
        q1_other: 'Only the memory article',
        q2: ['2'],
        q2_other: 'Custom, extra',
      },
    })
  })

  it('handles strict enums, booleans, numbers, and plain text fields', () => {
    const form = parseElicitationForm({
      sessionId: 'sess-2',
      mode: 'form',
      message: 'Configure run',
      requestedSchema: {
        type: 'object',
        properties: {
          env: { type: 'string', title: 'Environment', enum: ['dev', 'prod'] },
          confirm: { type: 'boolean', title: 'Proceed?' },
          retries: { type: 'integer', title: 'Retries' },
          ratio: { type: 'number', title: 'Ratio' },
          note: { type: 'string', title: 'Note', description: 'Short reason' },
        },
      },
    })!

    expect(form.input.questions).toEqual([
      {
        id: 'env',
        question: 'Environment',
        header: 'Environment',
        type: 'choice',
        options: [{ label: 'dev' }, { label: 'prod' }],
        multiSelect: false,
        allowOther: false,
      },
      { id: 'confirm', question: 'Proceed?', header: 'Proceed?', type: 'yesno', allowOther: false },
      { id: 'retries', question: 'Retries', header: 'Retries', type: 'text' },
      { id: 'ratio', question: 'Ratio', header: 'Ratio', type: 'text' },
      { id: 'note', question: 'Note', header: 'Short reason', type: 'text' },
    ])

    expect(
      elicitationResponse(form, {
        type: 'allow',
        updatedInput: {
          answers: { env: 'prod', confirm: '是', retries: '3.9', ratio: '0.75', note: 'ship it' },
        },
      }).response,
    ).toEqual({
      action: 'accept',
      content: { env: 'prod', confirm: true, retries: 3, ratio: 0.75, note: 'ship it' },
    })
  })

  it('uses params.message when a single field has no title or description', () => {
    const form = parseElicitationForm({
      sessionId: 'sess-3',
      mode: 'form',
      message: 'What branch should we deploy?',
      requestedSchema: {
        type: 'object',
        properties: { branch: { type: 'string' } },
      },
    })!
    expect(form.input.questions[0]?.question).toBe('What branch should we deploy?')
  })

  it('returns cancel on deny and null for non-form or empty schemas', () => {
    const form = parseElicitationForm(agyRequest())!
    expect(elicitationResponse(form, { type: 'deny' })).toEqual({
      response: { action: 'cancel' },
      answers: {},
    })

    expect(
      parseElicitationForm({
        sessionId: 'sess-1',
        mode: 'url',
        elicitationId: 'e-1',
        url: 'https://example.com',
        message: 'Sign in',
      }),
    ).toBeNull()

    expect(
      parseElicitationForm({
        sessionId: 'sess-1',
        mode: 'form',
        message: 'Empty',
        requestedSchema: { type: 'object', properties: {} },
      }),
    ).toBeNull()
  })
})
