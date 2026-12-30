import { useState } from 'react'
import { FormattedMessage } from 'react-intl'
import { BracesIcon } from 'lucide-react'
import { ToolOutput, normalizeToolOutputBlocks, type ToolPart } from '@/components/ai-elements/tool'
import { Button } from '@/components/ui/button'
import { CodeBlock, CodeBlockHighlightedContent } from '@/components/ui/code-block'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { mcpResultOf, readableJson } from '@shared/tool-rendering/toolSurface'

function hasNothingToShow(output: ToolPart['output']): boolean {
  if (output === undefined || output === null || output === '') return true
  const blocks = normalizeToolOutputBlocks(output)
  if (blocks) return blocks.length === 0
  const content = mcpResultOf(output)?.content
  return Array.isArray(content) && content.length === 0
}

/**
 * An opened `operon_cua_repl` step: what came back. The script it ran and the
 * raw result are for debugging, so they sit behind a button.
 */
export function ScriptResult({
  toolName,
  code,
  output,
  errorText,
  finished,
}: {
  toolName: string
  code?: string
  output: ToolPart['output']
  errorText?: string
  finished: boolean
}) {
  const [rawOpen, setRawOpen] = useState(false)
  const empty = hasNothingToShow(output)

  return (
    <>
      {(!empty || errorText) && <ToolOutput output={empty ? undefined : output} errorText={errorText} />}
      {empty && !errorText && finished && (
        <p className="text-xs">
          <FormattedMessage id="editor.tool.script.noOutput" defaultMessage="No output" />
        </p>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="-ml-2 h-7 gap-1.5 text-xs font-normal text-muted-foreground"
        onClick={() => setRawOpen(true)}
      >
        <BracesIcon className="h-3.5 w-3.5" />
        <FormattedMessage id="editor.tool.script.showRaw" defaultMessage="Show raw tool call" />
      </Button>
      <Dialog open={rawOpen} onOpenChange={setRawOpen}>
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              <FormattedMessage id="editor.tool.script.rawTitle" defaultMessage="Raw tool call" />
            </DialogTitle>
            <DialogDescription className="break-all font-mono text-xs">{toolName}</DialogDescription>
          </DialogHeader>
          <div className="max-h-[65vh] min-w-0 space-y-4 overflow-y-auto">
            {code && (
              <section className="min-w-0 space-y-1.5">
                <h3 className="text-xs text-muted-foreground">
                  <FormattedMessage id="editor.tool.script.code" defaultMessage="Code" />
                </h3>
                <CodeBlock size="sm">
                  <CodeBlockHighlightedContent code={code} language="javascript" wrap />
                </CodeBlock>
              </section>
            )}
            {output !== undefined && output !== null && (
              <section className="min-w-0 space-y-1.5">
                <h3 className="text-xs text-muted-foreground">
                  <FormattedMessage id="editor.tool.script.result" defaultMessage="Result" />
                </h3>
                <CodeBlock size="sm">
                  <CodeBlockHighlightedContent code={readableJson(output)} language="json" wrap />
                </CodeBlock>
              </section>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
