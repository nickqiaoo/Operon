"use client";

import { useState } from "react";
import { FormattedMessage } from "react-intl";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { countAxNodes, type AxNode, type AxSnapshot } from "@shared/tool-rendering/accessibilityTree";

/** Nodes at or below this depth start expanded; deeper containers stay folded. */
const DEFAULT_OPEN_DEPTH = 2;

export type AccessibilityTreeOutputProps = {
  snapshot: AxSnapshot;
  className?: string;
};

/**
 * Renders the accessibility tree of an app or a web page as a collapsible tree.
 *
 * The element index is the payload here — it is what the next tool call passes
 * to act on it — so it gets its own fixed, tabular column rather than
 * being buried mid-line.
 */
export const AccessibilityTreeOutput = ({ snapshot, className }: AccessibilityTreeOutputProps) => {
  // Remounting via `key` resets every row's local open state in one go.
  const [expansion, setExpansion] = useState<{ version: number; openAll: boolean | null }>({
    version: 0,
    openAll: null,
  });

  const setAll = (openAll: boolean) =>
    setExpansion((prev) => ({ version: prev.version + 1, openAll }));

  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {snapshot.header.map((line) => (
          <span key={line} className="font-mono text-[11px] text-muted-foreground">
            {line}
          </span>
        ))}
        <span className="text-[11px] text-muted-foreground">
          <FormattedMessage
            id="editor.accessibility.nodes"
            defaultMessage="{count, plural, one {# node} other {# nodes}}"
            values={{ count: snapshot.nodeCount }}
          />
        </span>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            className="text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => setAll(true)}
          >
            <FormattedMessage id="common.expandAll" defaultMessage="Expand all" />
          </button>
          <button
            type="button"
            className="text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => setAll(false)}
          >
            <FormattedMessage id="common.collapseAll" defaultMessage="Collapse all" />
          </button>
        </div>
      </div>

      {/* The tree is its own bounded scroller, the same height cap as the
          other tool output blocks (ToolOutput itself does not scroll). */}
      <div
        key={expansion.version}
        className="code-scrollbar max-h-64 overflow-auto rounded-lg border border-border/40 bg-muted/30 p-1.5 dark:border-border/35"
      >
        {snapshot.roots.map((node, i) => (
          <AxRow key={i} node={node} depth={0} openAll={expansion.openAll} />
        ))}
      </div>
    </div>
  );
};

const AxRow = ({
  node,
  depth,
  openAll,
}: {
  node: AxNode;
  depth: number;
  openAll: boolean | null;
}) => {
  const hasChildren = node.children.length > 0;
  const [open, setOpen] = useState(openAll ?? depth < DEFAULT_OPEN_DEPTH);

  const row = "flex w-full items-start gap-1.5 rounded px-1 py-0.5 text-left text-xs";
  const indent = { paddingLeft: `${depth * 12 + 4}px` };
  const content = (
    <>
      {hasChildren ? (
        <ChevronRightIcon
          className={cn(
            "mt-[3px] size-3 shrink-0 text-muted-foreground/70 transition-transform",
            open && "rotate-90",
          )}
        />
      ) : (
        <span className="size-3 shrink-0" />
      )}

      {node.index !== undefined && (
        <span className="shrink-0 font-mono tabular-nums text-muted-foreground">
          {node.index}
        </span>
      )}
      {node.role && <span className="shrink-0 font-mono text-muted-foreground">{node.role}</span>}
      {node.label && <span className="min-w-0 break-words">{node.label}</span>}
      {hasChildren && !open && (
        <span className="ml-auto shrink-0 pl-2 text-[10px] text-muted-foreground">
          {countAxNodes(node) - 1}
        </span>
      )}
    </>
  );

  return (
    <div>
      {hasChildren ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className={cn(row, "hover:bg-row-hover")}
          style={indent}
        >
          {content}
        </button>
      ) : (
        <div className={row} style={indent}>{content}</div>
      )}

      {hasChildren && open && (
        <div>
          {node.children.map((child, i) => (
            <AxRow key={i} node={child} depth={depth + 1} openAll={openAll} />
          ))}
        </div>
      )}
    </div>
  );
};
