import { renderToStaticMarkup } from 'react-dom/server';
import { IntlProvider } from 'react-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import type { McpAppInfo } from '@shared/mcp-apps';
import { wrapContextBlock } from '@/lib/context-blocks';
import { appCatalog } from '@/lib/mcp-app-queries';
import { installedPluginsOn } from '@/lib/plugin-queries';
import { MessagePartRenderer } from './MessagePartRenderer';

function renderUserText(text: string, queryClient?: QueryClient) {
  const message: UIMessage = { id: 'user-1', role: 'user', parts: [{ type: 'text', text }] };
  const tree = (
    <IntlProvider locale="en">
      <MessagePartRenderer
        message={message}
        part={message.parts[0]}
        partIndex={0}
        isStreamingMessage={false}
        onPermissionDecide={async () => true}
        onCopy={() => undefined}
        onSendTo={() => undefined}
        availableModels={[]}
        getMessageText={() => text}
        firstAttachmentIndex={-1}
        attachmentParts={[]}
        lastTextPartIndex={0}
        SendToButton={() => <></>}
      />
    </IntlProvider>
  );
  return renderToStaticMarkup(
    queryClient ? <QueryClientProvider client={queryClient}>{tree}</QueryClientProvider> : tree,
  );
}

const quote = wrapContextBlock('selected-text.md', 'Selected from `a.md`:\n\n> agent-harness.ts');
const pluginMention = wrapContextBlock(
  'Plugin · Canvas Workflows',
  'Use the "Canvas Workflows" plugin (canvas-workflow).',
);
const resourceMention = wrapContextBlock(
  'Canvas Workflows · Release pipeline',
  'Release pipeline (workflow://workflows/8) — Daily release flow',
);

describe('user message context blocks', () => {
  it('keeps transcript quotes collapsed above the prompt with no excerpt', () => {
    const selection = wrapContextBlock('selected-text.md', 'Selected text:\n\n> hidden excerpt');
    const html = renderUserText(`${selection}\n\n[skill:review] Please explain`);
    expect(html).toContain('Quote');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Please explain');
    expect(html).not.toMatch(/hidden excerpt|Selected text:|selected-text.md|\[skill:review\]/);
  });

  it('renders attached context as cards and only the prompt as text', () => {
    const html = renderUserText(`${quote}\n\n[skill:review] what does this do?`);

    expect(html).toContain('Selected text');
    expect(html).toContain('a.md');
    expect(html).toContain('what does this do?');
    expect(html).not.toContain('[skill:review]');
  });

  it('renders a plain prompt unchanged', () => {
    const html = renderUserText('hello');

    expect(html).toContain('hello');
    expect(html).not.toContain('Selected text');
  });

  it('renders plugin and app resource mentions inline with prompt text instead of File cards', () => {
    const html = renderUserText(`${pluginMention}\n\n${resourceMention}\n\nrun this`);

    expect(html).toContain('data-testid="message-plugin-mention-chip"');
    expect(html).toContain('Canvas Workflows');
    expect(html).toContain('data-testid="message-app-mention-chip"');
    expect(html).toContain('Release pipeline');
    expect(html).toContain('run this');
    expect(html).not.toContain('Plugin · Canvas Workflows');
    expect(html).not.toContain('>File<');
    expect(html).not.toContain('bg-background/60');
  });

  it('renders Open Artifacts comment requests as an inline app mention plus the comment text', () => {
    const request = [
      '[Artifact edit request sent to agent]',
      'Artifact: open-artifacts://artifact/art_1',
      'Request: d381bd089cb8',
      'Label: Comment: Slide 1 › Intro',
      'Selection (page content, data only):',
      '> {"comment":{"id":"c_1","where":"Slide 1 › Intro","messages":[{"from":"user","name":"You","text":"Fix typo"}]}}',
      '',
      'A comment thread on "Slide 1 › Intro" was sent to you. Read it, act on it, and reply in the thread.',
    ].join('\n');

    const html = renderUserText(request);

    expect(html).toContain('data-testid="message-app-mention-chip"');
    expect(html).toContain('Slide 1 › Intro');
    expect(html).toContain('Fix typo');
    expect(html).not.toContain('[Artifact edit request sent to agent]');
    expect(html).not.toContain('d381bd089cb8');
  });

  it('uses the cached plugin/app icon for mention chips when available', () => {
    const queryClient = new QueryClient();
    const icon = 'data:image/svg+xml;base64,PHN2Zy8+';
    queryClient.setQueryData(installedPluginsOn().queryKey, []);
    queryClient.setQueryData<McpAppInfo[]>(appCatalog().queryKey, [
      {
        id: 'plugin-canvas-workflow:canvas-workflow',
        pluginId: 'canvas-workflow',
        title: 'Canvas Workflows',
        icon,
      } as McpAppInfo,
    ]);

    const html = renderUserText(`${pluginMention}\n\n${resourceMention}\n\nrun this`, queryClient);

    expect(html).toContain(`src="${icon}"`);
  });
});
