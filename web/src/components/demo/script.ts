/*
 * What the hero demo plays. Every line here was produced by a real run in the
 * demo environment (operon-demo, 2026-12-16): the prompt was sent to a Project
 * on Codex / GPT-6-Luna, both threads ran on their own worktrees, and the
 * results, counts and diff below are what they reported.
 */

export const PROMPT = `Split this into two threads and start both now, each on its own branch:
1. api-server: add GET /v1/invoices/:id/pdf that returns a one-page PDF with the line items and the total, plus a test.
2. acme-web: add a pdfUrl field to the invoice JSON from GET /invoices/:id that points at the new endpoint, plus a test.`

export type Thread = {
  id: 'api' | 'web'
  title: string
  repo: string
  repoName: string
  /** The task as the main conversation wrote it for the thread. */
  brief: string
  firstStep: string
  step: string
  result: string
  files: number
  added: number
  removed: number
}

export const THREADS: Thread[] = [
  {
    id: 'api',
    title:
      'api-server: add GET /v1/invoices/:id/pdf that returns a one-page PDF with the line items and the total, plus a test.',
    repo: '~/repos/api-server',
    repoName: 'api-server',
    brief:
      'Implement GET /v1/invoices/:id/pdf returning a one-page PDF containing the invoice line items and total. Keep all monetary values in cents and ensure the displayed total matches the existing invoice total semantics.',
    firstStep: 'Reading src/routes.ts',
    step: 'Running npm test',
    result: 'Added the PDF endpoint and a focused test. npm test passed (3 tests).',
    files: 2,
    added: 90,
    removed: 0,
  },
  {
    id: 'web',
    title:
      'acme-web: add a pdfUrl field to the invoice JSON from GET /invoices/:id that points at the new endpoint, plus a test.',
    repo: '~/repos/acme-web',
    repoName: 'acme-web',
    brief:
      'Add a `pdfUrl` field to the invoice JSON returned by GET /invoices/:id, pointing to `/v1/invoices/:id/pdf`. Add an appropriate test. Run `npm test` and report the result.',
    firstStep: 'Reading src/server.ts',
    step: 'Editing test/invoice.test.ts',
    result: 'Added pdfUrl pointing to /v1/invoices/:id/pdf. npm test passed (4 tests).',
    files: 2,
    added: 35,
    removed: 3,
  },
]

export type DiffLine = { kind: 'add' | 'del' | 'ctx'; text: string }

/** acme-web src/server.ts, first hunks of the thread's change. */
export const DIFF_FILE = 'acme-web/src/server.ts'
export const DIFF: DiffLine[] = [
  { kind: 'ctx', text: "import { createServer } from 'node:http'" },
  { kind: 'ctx', text: "import { createInvoice, calculateTotal } from './billing/invoice.ts'" },
  { kind: 'ctx', text: '' },
  { kind: 'del', text: 'const invoices = new Map<string, ReturnType<typeof createInvoice>>()' },
  { kind: 'add', text: 'export function invoiceJson(invoice: ReturnType<typeof createInvoice>) {' },
  { kind: 'add', text: '  return {' },
  { kind: 'add', text: '    ...invoice,' },
  { kind: 'add', text: '    total: calculateTotal(invoice.items),' },
  { kind: 'add', text: '    pdfUrl: `/v1/invoices/${encodeURIComponent(invoice.id)}/pdf`,' },
  { kind: 'add', text: '  }' },
  { kind: 'add', text: '}' },
  { kind: 'add', text: '' },
  { kind: 'add', text: 'export function createApp() {' },
  { kind: 'add', text: '  const invoices = new Map<string, ReturnType<typeof createInvoice>>()' },
  { kind: 'ctx', text: '' },
  { kind: 'del', text: 'const server = createServer(async (req, res) => {' },
  { kind: 'add', text: '  return createServer(async (req, res) => {' },
  { kind: 'ctx', text: "  if (req.method === 'POST' && req.url === '/invoices') {" },
  { kind: 'ctx', text: "    let body = ''" },
  { kind: 'ctx', text: '    for await (const chunk of req) body += chunk' },
  { kind: 'ctx', text: '  …' },
  { kind: 'add', text: "  const invoiceMatch = req.method === 'GET'" },
  { kind: 'add', text: '    ? req.url?.match(/^\\/invoices\\/([^/?]+)$/) : null' },
  { kind: 'add', text: '  if (invoiceMatch) {' },
  { kind: 'add', text: '    const invoice = invoices.get(decodeURIComponent(invoiceMatch[1]))' },
  { kind: 'add', text: '    if (!invoice) {' },
  { kind: 'add', text: '      res.writeHead(404).end()' },
  { kind: 'add', text: '      return' },
  { kind: 'add', text: '    }' },
  { kind: 'add', text: "    res.writeHead(200, { 'content-type': 'application/json' })" },
  { kind: 'add', text: '    res.end(JSON.stringify(invoiceJson(invoice)))' },
  { kind: 'add', text: '    return' },
  { kind: 'add', text: '  }' },
  { kind: 'ctx', text: '  res.writeHead(404).end()' },
  { kind: 'ctx', text: '})' },
]
