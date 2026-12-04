/**
 * What changed between two accessibility trees, in the text the model reads.
 *
 * cua-driver can diff reads itself (`since`), but its diff is made from the
 * markdown alone, and the markdown does not say which rows are selected:
 * selecting a row in a list came back as "no change". Comparing the rendered
 * text here includes that mark, and keeps the baseline per conversation instead
 * of sharing whatever another conversation last read.
 */

/** Rows past which the comparison is not worth its quadratic cost. */
const MAX_COMPARED_ROWS = 1_500;
/** A diff this close to the size of the tree saves nothing and reads worse. */
const MAX_DIFF_RATIO = 0.6;

interface Row {
  /** The whole row, continuation lines included. */
  text: string;
  /** The row without its index: what two snapshots are matched on. */
  key: string;
  index: number | undefined;
}

/** A label or action name can contain newlines, so a row runs until the next
 *  line that opens one. Lines before the first row are notes about the tree. */
function parseRows(tree: string): Row[] {
  const rows: string[] = [];
  let inRows = false;
  for (const line of tree.split("\n")) {
    const opensRow = /^\s*- /u.test(line);
    inRows ||= opensRow;
    if (opensRow || !inRows) rows.push(line);
    else rows[rows.length - 1] += `\n${line}`;
  }
  return rows.map((text) => text.trimEnd()).filter((text) => text !== "").map((text) => {
    const match = /^(\s*- )\[(\d+)\] /u.exec(text);
    return {
      text,
      key: match ? `${match[1]}${text.slice(match[0].length)}` : text,
      index: match ? Number(match[2]) : undefined,
    };
  });
}

/** A row as a diff line shows it: no indentation, no list marker. */
function bare(row: Row): string {
  return row.text.replace(/^\s*- /u, "");
}

/** Index pairs of the longest common subsequence of row keys. */
function matchRows(a: Row[], b: Row[]): Array<[number, number]> {
  let start = 0;
  while (start < a.length && start < b.length && a[start]!.key === b[start]!.key) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1]!.key === b[endB - 1]!.key) {
    endA -= 1;
    endB -= 1;
  }
  const rows = endA - start;
  const cols = endB - start;
  const table = Array.from({ length: rows + 1 }, () => new Uint16Array(cols + 1));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      table[i]![j] = a[start + i]!.key === b[start + j]!.key
        ? table[i + 1]![j + 1]! + 1
        : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < start; i += 1) pairs.push([i, i]);
  for (let i = 0, j = 0; i < rows && j < cols;) {
    if (a[start + i]!.key === b[start + j]!.key) pairs.push([start + i++, start + j++]);
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) i += 1;
    else j += 1;
  }
  for (let i = endA, j = endB; i < a.length; i += 1, j += 1) pairs.push([i, j]);
  return pairs;
}

/** Two rows that are the same control with a different value, label or state. */
function sameControl(a: Row, b: Row): boolean {
  const shape = (row: Row) => {
    const indent = /^\s*/u.exec(row.text)![0].length;
    const role = /^\s*- (?:\[\d+\] )?(\S+)/u.exec(row.text)?.[1] ?? "";
    const id = /\bid=(\S+?)[\s\]]/u.exec(row.text)?.[1] ?? "";
    return `${indent}|${role}|${id}`;
  };
  return shape(a) === shape(b);
}

/** "[5]-[9] are now [6]-[10]" for the runs of unchanged rows that were renumbered. */
function renumbered(pairs: Array<[Row, Row]>): string[] {
  const runs: Array<{ from: number; to: number; shift: number }> = [];
  for (const [before, after] of pairs) {
    if (before.index == null || after.index == null || before.index === after.index) continue;
    const shift = after.index - before.index;
    const run = runs[runs.length - 1];
    if (run != null && run.shift === shift && before.index > run.to) run.to = before.index;
    else runs.push({ from: before.index, to: before.index, shift });
  }
  return runs.map(({ from, to, shift }) =>
    from === to ? `[${from}] is now [${from + shift}]` : `[${from}]-[${to}] are now [${from + shift}]-[${to + shift}]`);
}

export const NO_TREE_CHANGE = "No accessibility changes since the previous state. Element indexes are unchanged.";

/**
 * The change from `before` to `after`, or `undefined` when the full tree is the
 * better thing to show.
 */
export function diffTrees(before: string, after: string): string | undefined {
  if (before === after) return NO_TREE_CHANGE;
  const a = parseRows(before);
  const b = parseRows(after);
  if (a.length > MAX_COMPARED_ROWS || b.length > MAX_COMPARED_ROWS) return undefined;
  const pairs = matchRows(a, b);
  const keptA = new Set(pairs.map(([i]) => i));
  const keptB = new Set(pairs.map(([, j]) => j));
  const removed = a.filter((_, i) => !keptA.has(i));
  const added = b.filter((_, j) => !keptB.has(j));

  // A value that changed reads as one row removed and one added; say it once.
  const lines: string[] = [];
  const gone = [...removed];
  for (const row of added) {
    const at = gone.findIndex((old) => sameControl(old, row) && (old.index === row.index || old.index == null));
    if (at >= 0) gone.splice(at, 1);
    lines.push(`${at >= 0 ? "~" : "+"} ${bare(row)}`);
  }
  for (const row of gone) lines.push(`- ${bare(row)}`);

  const shifts = renumbered(pairs.map(([i, j]) => [a[i]!, b[j]!]));
  if (lines.length === 0 && shifts.length === 0) return NO_TREE_CHANGE;
  const body = [
    "Changes since the previous state: + added, ~ changed, - removed (with its old index). Rows not listed are as before.",
    ...(shifts.length > 0 ? [`Renumbered: ${shifts.join("; ")}.`] : []),
    ...lines,
  ].join("\n");
  return body.length > after.length * MAX_DIFF_RATIO ? undefined : body;
}
