/**
 * What an external agent sent back when a turn of its ended, read out of the message the
 * server wrote for the parent agent (`externalAgentResultMessage` in
 * server/src/services/external-agent-result.ts).
 */
export interface ExternalAgentResult {
  agentId?: string;
  /** The provider that ran it: `codex`, `antigravity`, … */
  agentType: string;
  description: string;
  status: string;
  /** Its conversation, on `machine` when that is set and on the parent's machine otherwise. */
  chatId?: number;
  machine?: string;
  /** Its final answer, or why it failed. */
  result: string;
  /** The message as the parent agent read it. */
  raw: string;
}

// The server escapes `<` inside every field, so the first closing tag ends the block even
// when the prompt or the answer quotes another result.
const RESULT = /\[External Agent Result\]\s*<external-agent-result>([\s\S]*?)<\/external-agent-result>/g;

// `&amp;` last: `&amp;lt;` is the text `&lt;`, not a `<`.
const unescape = (value: string) => value.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

function field(block: string, tag: string): string | undefined {
  const value = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(block)?.[1];
  return value === undefined ? undefined : unescape(value).trim();
}

/**
 * The results a message carries: several when agents finished close together and the server
 * delivered them at once. Undefined unless the message starts with one, so a message that
 * only quotes a result stays the message it is.
 */
export function parseExternalAgentResults(text: string): ExternalAgentResult[] | undefined {
  const message = text.trim();
  const matches = [...message.matchAll(RESULT)];
  if (matches[0]?.index !== 0) return undefined;
  return matches.map((match, index) => {
    const block = match[1];
    const chatId = Number(field(block, 'db-chat-id'));
    return {
      agentId: field(block, 'agent-id'),
      agentType: field(block, 'agent-type') || 'agent',
      description: field(block, 'description') ?? '',
      status: field(block, 'status') ?? 'completed',
      chatId: chatId > 0 ? chatId : undefined,
      machine: field(block, 'machine'),
      result: field(block, 'result') ?? '',
      raw: message.slice(match.index, matches[index + 1]?.index).trim(),
    };
  });
}
