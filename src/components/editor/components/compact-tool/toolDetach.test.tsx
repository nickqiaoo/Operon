import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { describe, expect, it } from 'vitest';
import type { UIMessage } from 'ai';
import { detachOffers } from '../../utils/chatMetadata';
import { movedTaskId, movedToBackground, ToolDetachContext } from '../tool-detach-context';
import { CompactToolCall } from './CompactToolCall';
import { segmentMessageParts } from './segmentParts';

const bash = (toolCallId: string) => ({
  type: 'dynamic-tool', toolName: 'Bash', toolCallId, state: 'output-available', input: { command: 'make' }, output: 'line 1',
});
const row = (ids: string[]) => renderToStaticMarkup(
  <IntlProvider locale="en">
    <ToolDetachContext.Provider value={new Map(ids.map(id => [id, 'exec-' + id]))}>
      <CompactToolCall toolPart={bash('a')} messageId="m" partIndex={0} onPermissionDecide={async () => true} />
    </ToolDetachContext.Provider>
  </IntlProvider>,
);

describe('a tool call that can be moved to the background', () => {
  it('reads as running though it has streamed output', () => {
    expect(row(['a'])).toContain('data-status="running"');
    expect(row(['b'])).not.toContain('data-status="running"');
  });

  it('keeps its own row instead of folding into a group', () => {
    const parts = ['a', 'b', 'c'].map(bash) as unknown as UIMessage['parts'];
    expect(segmentMessageParts(parts, new Set(), -1, new Set(['b']))).toEqual([
      { type: 'tool-group', partIndices: [0] },
      { type: 'single', partIndex: 1 },
      { type: 'tool-group', partIndices: [2] },
    ]);
  });

  it('reads the ids off the streaming reply', () => {
    const message = { id: 'm', role: 'assistant', parts: [], metadata: { detachable: ['a', 1] } } as unknown as UIMessage;
    expect(detachOffers(message)).toEqual([]);
    message.metadata = { detachExecutions: [['expired', null], ['a', 'new'], ['other', '']] };
    expect(detachOffers(message)).toEqual([['a', 'new']]);
  });
});

describe('movedToBackground', () => {
  it('knows the engine answers, not output that mentions them', () => {
    expect(movedToBackground('Moved to background task bash-1 by the user.\nmore')).toBe(true);
    expect(movedToBackground('Command still running after 2 minutes; moved to background task bash-1. It was not stopped.\n')).toBe(true);
    expect(movedTaskId('Moved to background task code-1 by the user.')).toBe('code-1');
    expect(movedTaskId('Command still running after 10s; moved to background task bash-2. It was not stopped.')).toBe('bash-2');
    expect(movedTaskId('MCP task running in background. task_id: mcp-3.')).toBe('mcp-3');
    expect(movedToBackground('MCP task running in background. task_id: mcp-1.')).toBe(true);
    expect(movedToBackground('log: Moved to background task bash-1.')).toBe(false);
    expect(movedToBackground({ stdout: '' })).toBe(false);
  });
});
