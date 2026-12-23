import { parse } from "just-bash";
import { ELEMENT } from "./arith.mjs";

/**
 * Bash forgets what failed inside a pipe: `fennec list_deals --stge won | wc -l` would answer 0 as a success.
 * Each stage but the last that fails is looked at, which changes nothing about how the script runs (as
 * `pipefail` would). A search that found nothing did not fail.
 */
export const STAGE = "__stage";
const FINDS_NOTHING = new Set(["grep", "egrep", "fgrep", "rg", "diff", "test", "[", "false"]);

const command = (text) => parse(text).statements[0].pipelines[0].commands[0];
const plainName = (node) => (node?.type === "SimpleCommand" && node.name?.parts.length === 1 && node.name.parts[0].type === "Literal" ? node.name.parts[0].value : null);

function past(text, from) {
  if (text[from] === "`") return text.indexOf("`", from + 1) + 1 || text.length;
  const close = [];
  for (let at = from; at < text.length; at++) {
    const c = text[at];
    if (c === "\\") at++;
    else if (c === "'" && close.at(-1) !== '"' && close.at(-1) !== "}") at = text.indexOf("'", at + 1) < 0 ? text.length : text.indexOf("'", at + 1);
    else if (c === close.at(-1)) {
      close.pop();
      if (!close.length) return at + 1;
    } else if (c === '"') close.push('"');
    else if (c === "{" || (c === "(" && close.at(-1) !== '"') || (c === "(" && text[at - 1] === "$")) close.push(c === "{" ? "}" : ")");
  }
  throw new Error(`put the $(...) inside $((...)) in a variable first: n=$(...); echo $((n + 1))`);
}
/** The text with its expansions, then each element it names. */
function arithmetic(text) {
  let out = "";
  const elements = [];
  for (let at = 0; at < text.length; ) {
    const c = text[at];
    if (c === '"') at++;
    else if (c === "`" || (c === "$" && /[({]/.test(text[at + 1] ?? ""))) {
      const end = past(text, at);
      out += text.slice(at, end);
      at = end;
    } else if (c === "$") {
      const name = /^\$(\w+|.)?/.exec(text.slice(at))[0];
      out += name;
      at += name.length;
    } else {
      const word = /^\w+/.exec(text.slice(at))?.[0] ?? c;
      at += word.length;
      if (!/^[A-Za-z_]/.test(word) || text[at] !== "[") {
        out += word === "\\" ? "" : word;
        continue;
      }
      let end = at + 1;
      for (let depth = 1; depth && end < text.length; ) {
        if (text[end] === "`" || (text[end] === "$" && /[({]/.test(text[end + 1] ?? ""))) end = past(text, end);
        else depth += { "[": 1, "]": -1 }[text[end++]] ?? 0;
      }
      const sub = text.slice(at + 1, end - 1).replace(/"/g, "");
      if (/\+\+|--|[^=!<>]=(?!=)/.test(sub)) throw new Error(`change the subscript of ${word}[${sub}] on a line of its own`);
      out += ELEMENT + elements.length;
      elements.push(`${word} "${sub}" "\${${word}[${sub}]}"`);
      at = end;
    }
  }
  return [`"${out}"`, ...elements].join(" ");
}
/** just-bash keeps the closing `))` of one that ends in a bracket of its own. */
function textOf(node) {
  const text = node?.originalText ?? "";
  const over = text.split(")").length - text.split("(").length;
  return over >= 2 && /\)\s*\)$/.test(text) ? text.replace(/\)\s*\)$/, "") : text;
}

let loops = 0;
/** A while loop that does c before every turn but the first, so `continue` still does it. */
function loop(node) {
  const flag = `__turn${loops++}`;
  const does = (part, otherwise) => (textOf(node[part]).trim() ? `((${textOf(node[part])}))` : otherwise);
  const group = command(`{ ${does("init", ":")} || :; ${flag}=; while [ -n "$${flag}" ] && ${does("update", ":")}; ${flag}=1; ${does("condition", ":")}; do :; done; }`);
  group.body.at(-1).pipelines[0].commands[0].body = node.body;
  group.redirections = node.redirections;
  return group;
}

export const syntax = {
  name: "syntax",
  transform({ ast }) {
    const shape = JSON.stringify(ast);
    const functions = new Set([...shape.matchAll(/"type":"FunctionDef","name":"([^"]+)"/g)].map((m) => m[1]));
    const strict = /"value":"-[a-z]*e[a-z]*"|"value":"errexit"/.test(shape) && /"value":"set"/.test(shape);
    const folders = (words) => {
      for (const { parts = [] } of words ?? []) if (parts.length > 1 && parts.at(-2).type === "Glob" && parts.at(-1).value === "/") throw new Error('*/ gives files too here: write find . -maxdepth 1 -mindepth 1 -type d, or test each with [ -d "$f" ]');
    };
    // just-bash's own patterns know the letters of ASCII only, and would say that "é" is none.
    const letters = (pattern) => {
      const name = /\[:(alpha|alnum|upper|lower|punct):\]/.exec(JSON.stringify(pattern ?? ""))?.[1];
      if (name) throw new Error(`[[:${name}:]] knows no accents in a pattern of the shell itself: use grep -E or sed -E, or write the letters out ([a-zA-Z])`);
    };
    const become = {
      CondBinary: (node) => (letters(node.right), node),
      CaseItem: (node) => (letters(node.patterns), node),
      ParameterExpansion: (node) => (letters(node.operation?.pattern), node),
      ArithmeticExpansion: (node) => ({ type: "CommandSubstitution", legacy: false, body: walk(parse(`__arith print ${arithmetic(textOf(node.expression))}`)) }),
      ArithmeticCommand: (node) => ({ ...walk(command(`__arith test ${arithmetic(textOf(node.expression))}`)), redirections: node.redirections }),
      CStyleFor: (node) => walk(loop(node)),
      For: (node) => (folders(node.words), node),
      ArithmeticExpression(node) {
        // What is left is a place in a text or an array, which just-bash reckons itself.
        if (/`|\$\((?!\()/.test(textOf(node))) throw new Error("put the $(...) of a subscript in a variable first");
        return node;
      },
      SimpleCommand(node) {
        const [one, more] = node.assignments;
        const value = one?.value?.parts;
        if (!node.name && one && !more && !one.append && !one.array && !node.redirections.length && value?.length === 1) {
          const sum = value[0].type === "DoubleQuoted" && value[0].parts.length === 1 ? value[0].parts[0] : value[0];
          const [, name, sub = ""] = /^(\w+)(?:\[([^]*)\])?$/.exec(one.name) ?? [];
          if (sum.type === "ArithmeticExpansion" && name) return walk(command(`__arith set ${name} "${sub.replace(/"/g, "")}" ${arithmetic(textOf(sum.expression))}`));
        }
        folders([...node.args, ...node.assignments.flatMap((a) => a.array ?? [])]);
        if (plainName(node) === "let") {
          node.name.parts[0].value = "__arith";
          node.args.unshift({ type: "Word", parts: [{ type: "Literal", value: "let" }] });
        }
        // `x="fennec list_deals"; $x --limit 5` runs the words of $x, which just-bash takes for one name.
        if (!functions.size && node.name?.parts.length === 1 && node.name.parts[0].type === "ParameterExpansion") {
          node.args.unshift(node.name);
          node.name = { type: "Word", parts: [{ type: "Literal", value: "command" }] };
        }
        return node;
      },
      Statement(node) {
        // With `set -e`, a failure inside f of `f || x` ends just-bash's script; inside `if f` it does not, as in
        // bash.
        const inner = (p) => ["Group", "Subshell"].includes(p.commands[0].type) || functions.has(plainName(p.commands[0]));
        if (!strict || !node.pipelines.slice(0, -1).some((p) => p.commands.length === 1 && inner(p))) return node;
        if (node.pipelines.length !== 2 || node.operators[0] !== "||" || node.pipelines[0].negated) throw new Error("with set -e, write `f && x` as: if f; then x; fi");
        const choice = command("if :; then :; else :; fi");
        choice.clauses[0].condition = [{ ...node, pipelines: [node.pipelines[0]], operators: [], background: false }];
        choice.elseBody = [{ ...node, pipelines: [node.pipelines[1]], operators: [], background: false }];
        return { ...node, pipelines: [{ type: "Pipeline", commands: [choice], negated: false }], operators: [] };
      },
      Pipeline(node) {
        node.commands = node.commands.map((one, i) => {
          const name = plainName(one);
          if (name === null || FINDS_NOTHING.has(name) || i === node.commands.length - 1) return one;
          const group = command(`{ : || ${STAGE} $? ${name}; }`);
          group.body[0].pipelines[0].commands[0] = one;
          return group;
        });
        return node;
      },
    };
    const before = new Set(["ArithmeticExpansion", "ArithmeticCommand", "CStyleFor"]);
    const walk = (node) => {
      if (Array.isArray(node)) return node.map(walk);
      if (typeof node !== "object" || node === null) return node;
      // The expression inside is a text here, and is walked once it has been written anew.
      if (before.has(node.type) || (node.type === "SimpleCommand" && !node.name)) {
        const now = become[node.type](node);
        if (now !== node) return now;
      }
      for (const [name, value] of Object.entries(node)) node[name] = walk(value);
      return become[node.type] && !(node.type === "SimpleCommand" && !node.name) ? become[node.type](node) : node;
    };
    return { ast: walk(ast) };
  },
};
