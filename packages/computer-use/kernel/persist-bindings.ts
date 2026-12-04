import { parse, type Node, type Pattern, type Program, type Statement, type ModuleDeclaration } from "acorn";

/**
 * Makes top-level declarations outlive the call that made them, the way they do
 * in a REPL.
 *
 * Each call runs inside an async function so that it can `await`, which on its
 * own makes every `let` local to that call. A model then loses the binding it
 * just made and has to fetch it again, or learn to write `globalThis.x = …`
 * everywhere. Here the declarations at the top level become assignments to the
 * context's global object instead. Declaring a name again replaces it, and what
 * was declared before an error survives the error.
 *
 * Only the top level is touched. A `let` inside a block, loop or function keeps
 * its own scope.
 */

interface Edit {
  start: number;
  end: number;
  text: string;
}

export interface PersistedSource {
  source: string;
  /** Names the code declares at the top level. */
  names: string[];
}

function patternNames(pattern: Pattern, out: string[]): void {
  switch (pattern.type) {
    case "Identifier":
      out.push(pattern.name);
      return;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        patternNames(property.type === "RestElement" ? property.argument : property.value, out);
      }
      return;
    case "ArrayPattern":
      for (const element of pattern.elements) if (element != null) patternNames(element, out);
      return;
    case "RestElement":
      patternNames(pattern.argument, out);
      return;
    case "AssignmentPattern":
      patternNames(pattern.left, out);
      return;
    default:
      return;
  }
}

function parseProgram(code: string): Program | undefined {
  try {
    return parse(code, {
      ecmaVersion: "latest",
      sourceType: "script",
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
      allowHashBang: false,
    });
  } catch {
    // Leave it as written: running it produces the engine's own, better message.
    return undefined;
  }
}

export function persistBindings(code: string): PersistedSource {
  const program = parseProgram(code);
  if (program == null) return { source: code, names: [] };
  const slice = (node: Node) => code.slice(node.start, node.end);
  const names: string[] = [];
  const functions: string[] = [];
  const edits: Edit[] = [];

  for (const node of program.body as Array<Statement | ModuleDeclaration>) {
    if (node.type === "VariableDeclaration") {
      const assignments: string[] = [];
      for (const declarator of node.declarations) {
        patternNames(declarator.id, names);
        if (declarator.init != null) assignments.push(`(${slice(declarator.id)} = ${slice(declarator.init)})`);
        // `var x;` on its own keeps the value x already has; `let x;` resets it.
        else if (node.kind !== "var") assignments.push(`(${slice(declarator.id)} = undefined)`);
      }
      // The leading semicolon keeps a parenthesis from calling the line above.
      edits.push({ start: node.start, end: node.end, text: `;${assignments.join(", ")};` });
    } else if (node.type === "FunctionDeclaration") {
      names.push(node.id.name);
      functions.push(node.id.name);
    } else if (node.type === "ClassDeclaration") {
      names.push(node.id.name);
      edits.push({ start: node.start, end: node.end, text: `;(${node.id.name} = ${slice(node)});` });
    }
  }

  let source = code;
  for (const edit of edits.reverse()) {
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  }
  // Function declarations stay where they are, so they can be called above their
  // own line; publishing them is the first thing that runs. On the same line as
  // the first statement, so reported line numbers do not move.
  if (functions.length > 0) {
    source = `${functions.map((name) => `globalThis.${name} = ${name};`).join(" ")} ${source}`;
  }
  return { source, names: [...new Set(names)] };
}
