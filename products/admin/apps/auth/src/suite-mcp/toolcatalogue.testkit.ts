/**
 * Every product's tools as the gateway would list them, read offline from the repository, for the gateway's
 * tests (`toolindex.eval.test.ts`, `toolindex.lint.test.ts`, `toolcatalogue.test.ts`). Test-only, like
 * `contracts.testkit.ts`: it imports the TypeScript compiler (a devDependency) and walks the repository, so
 * nothing outside a `*.test.ts` imports it, and vitest does not collect it.
 *
 * The tool index (`toolindex.ts`) is only as good as what it searches, and what it searches is each
 * product's live listing, which a test in Admin cannot start nine servers to fetch. The committed
 * `mcp-contract.json` files are the authority for names and parameters but carry no words. So this reads
 * the words from each product's own tool definitions with TypeScript's parser: the object literal or the
 * `registerTool` call whose name is a contracted tool, its `title` and `description`, and each parameter's
 * description where the schema is written inline. Nothing is executed.
 *
 * A description built at runtime from a value in another module reads as far as this file can see; a
 * parameter whose schema comes from another module is `unknown`, never `missing`, so the description lint
 * (`toolindex.lint.test.ts`) fails only what is really undescribed. `toolcatalogue.test.ts` holds every
 * contracted tool to having been found, so a new way of writing a tool fails loudly rather than vanishing
 * from the eval.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { namespaceTools, type UpstreamTool } from "./gateway";
import { SUITE_PRODUCTS } from "./names";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../../..");

interface Source {
  /** The committed contract: names and parameters. */
  contract: string;
  /** Where the tool definitions live, and which files there. */
  dir: string;
  files: RegExp;
  /** The product's tsconfig paths, so a schema imported from elsewhere in it reads through. */
  aliases: Aliases;
}

const root = (dir: string): Aliases => [["@/", dir]];

/** One row per gateway prefix (`toolcatalogue.test.ts` holds it to `SUITE_PRODUCTS`). */
export const SOURCES: Readonly<Record<string, Source>> = {
  arctic: { contract: "products/arctic/lib/mcp-contract.json", dir: "products/arctic/lib", files: /^mcp-[\w-]+\.ts$/, aliases: root("products/arctic") },
  fennec: { contract: "products/crm/src/mcp/mcp-contract.json", dir: "products/crm/src/mcp", files: /\.ts$/, aliases: root("products/crm/src") },
  corsac: { contract: "products/corsac/lib/mcp/mcp-contract.json", dir: "products/corsac/lib/mcp", files: /\.ts$/, aliases: root("products/corsac") },
  pampas: { contract: "products/pampas/lib/mcp/mcp-contract.json", dir: "products/pampas/lib/mcp", files: /\.ts$/, aliases: root("products/pampas") },
  library: { contract: "products/library/lib/mcp/mcp-contract.json", dir: "products/library/lib/mcp", files: /\.ts$/, aliases: root("products/library") },
  cape: { contract: "products/cape/lib/mcp/mcp-contract.json", dir: "products/cape/lib/mcp", files: /\.ts$/, aliases: root("products/cape") },
  pulse: {
    contract: "products/pulse/apps/api/src/mcp/mcp-contract.json",
    dir: "products/pulse/apps/api/src/mcp",
    files: /\.ts$/,
    aliases: [["@pulse/shared", "products/pulse/packages/shared/src"]],
  },
  admin: { contract: "products/admin/apps/auth/src/mcp/mcp-contract.json", dir: "products/admin/apps/auth/src/mcp", files: /\.ts$/, aliases: root("products/admin/apps/auth/src") },
  culpeo: { contract: "products/communications/lib/mcp/mcp-contract.json", dir: "products/communications/lib/mcp", files: /\.ts$/, aliases: root("products/communications") },
};

/** A parameter's description: its text, `null` when the schema is inline and says nothing, `undefined` when it is out of sight. */
export type ParamWords = string | null | undefined;

export interface CatalogueTool {
  /** The product's own name for it, unprefixed. */
  tool: string;
  title: string;
  description: string;
  params: Record<string, ParamWords>;
  /** Each parameter's allowed values, where its schema lists them. */
  values: Values;
  required: string[];
  readOnly?: boolean;
  /** Where the definition was found, for a lint message. */
  file: string;
}

/** Pulse stays out of the public export: a product whose directory is not in this tree has nothing to read. */
export const inTree = (prefix: string): boolean => existsSync(resolve(REPO, SOURCES[prefix]!.contract));

function walk(dir: string, files: RegExp): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (entry !== "node_modules" && entry !== "__tests__") out.push(...walk(path, files));
    } else if (files.test(entry) && !/\.(test|spec)\.ts$/.test(entry) && !entry.endsWith(".d.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** A name as a file sees it: the expression it was given, and the scope that expression reads in. */
interface Binding {
  e: ts.Expression;
  scope: Scope;
}

/** What a function hands back, when it is one expression or its first `return`. */
function returned(body: ts.ConciseBody | undefined): ts.Expression | undefined {
  if (!body) return undefined;
  if (!ts.isBlock(body)) return body;
  for (const statement of body.statements) if (ts.isReturnStatement(statement)) return statement.expression;
  return undefined;
}

/** How a product's bare specifiers map onto files: `@/` and the like. */
export type Aliases = ReadonlyArray<readonly [string, string]>;

function moduleFile(from: string, specifier: string, aliases: Aliases): string | undefined {
  let base: string | undefined;
  if (specifier.startsWith(".")) base = resolve(dirname(from), specifier);
  else {
    const hit = aliases.find(([prefix]) => specifier === prefix.replace(/\/$/, "") || specifier.startsWith(prefix));
    if (hit) base = resolve(REPO, hit[1], specifier.slice(hit[0].length).replace(/^\//, ""));
  }
  if (!base) return undefined;
  const stem = base.replace(/\.(ts|js|mjs)$/, "");
  return [`${stem}.ts`, `${stem}.tsx`, join(stem, "index.ts"), base].find((f) => existsSync(f) && statSync(f).isFile());
}

/**
 * A file's names: every `const X = …`, every function that returns one expression (`fn:<name>`, for
 * `description: installConfigToolDescription()`), and what it imports or re-exports from the product's
 * own files, read the first time it is asked for. A schema written in another module (Culpeo's
 * `lib/http/schemas.ts`, Pulse's `@pulse/shared`) reads through, in its own file's scope.
 */
class Scope {
  private readonly local = new Map<string, ts.Expression>();
  private readonly imports = new Map<string, { file: string; name: string }>();
  private readonly stars: string[] = [];

  constructor(
    readonly path: string,
    file: ts.SourceFile,
    private readonly loader: (path: string) => Scope | undefined,
    aliases: Aliases,
  ) {
    const add = (key: string, e: ts.Expression | undefined) => {
      if (e && !this.local.has(key)) this.local.set(key, e);
    };
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        add(node.name.text, node.initializer);
        const init = unwrap(node.initializer);
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) add(`fn:${node.name.text}`, returned(init.body));
      }
      if (ts.isFunctionDeclaration(node) && node.name) add(`fn:${node.name.text}`, returned(node.body));
      ts.forEachChild(node, visit);
    };
    visit(file);
    for (const st of file.statements) {
      if (!(ts.isImportDeclaration(st) || ts.isExportDeclaration(st))) continue;
      const spec = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? moduleFile(path, st.moduleSpecifier.text, aliases) : undefined;
      if (!spec) continue;
      if (ts.isImportDeclaration(st)) {
        const named = st.importClause?.namedBindings;
        if (named && ts.isNamedImports(named)) {
          for (const el of named.elements) this.imports.set(el.name.text, { file: spec, name: (el.propertyName ?? el.name).text });
        }
      } else if (!st.exportClause) {
        this.stars.push(spec);
      } else if (ts.isNamedExports(st.exportClause)) {
        for (const el of st.exportClause.elements) this.imports.set(el.name.text, { file: spec, name: (el.propertyName ?? el.name).text });
      }
    }
  }

  get(name: string, seen = new Set<string>()): Binding | undefined {
    const e = this.local.get(name);
    if (e) return { e, scope: this };
    const key = `${this.path}#${name}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    const fnName = name.startsWith("fn:") ? name.slice(3) : null;
    const imported = this.imports.get(fnName ?? name);
    if (imported) return this.loader(imported.file)?.get(fnName ? `fn:${imported.name}` : imported.name, seen);
    for (const star of this.stars) {
      const hit = this.loader(star)?.get(name, seen);
      if (hit) return hit;
    }
    return undefined;
  }
}

const unwrap = (e: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)
    ? unwrap(e.expression)
    : e;

/** A string expression's text, as far as this file shows it; an unseen part reads as nothing. */
function text(e: ts.Expression | undefined, scope: Scope, depth = 0): string | undefined {
  if (!e || depth > 8) return undefined;
  const x = unwrap(e);
  if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x) || ts.isNumericLiteral(x)) return x.text;
  if (ts.isTemplateExpression(x)) {
    return x.head.text + x.templateSpans.map((s) => (text(s.expression, scope, depth) ?? "") + s.literal.text).join("");
  }
  if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    // Not deeper: a long `"…" + "…"` chain nests one level per piece, and only a name read through can loop.
    const l = text(x.left, scope, depth);
    const r = text(x.right, scope, depth);
    return l === undefined && r === undefined ? undefined : (l ?? "") + (r ?? "");
  }
  if (ts.isConditionalExpression(x)) return text(x.whenTrue, scope, depth) ?? text(x.whenFalse, scope, depth);
  if (ts.isIdentifier(x)) {
    const b = scope.get(x.text);
    return b && text(b.e, b.scope, depth + 1);
  }
  if (ts.isCallExpression(x) && ts.isIdentifier(x.expression)) {
    const b = scope.get(`fn:${x.expression.text}`);
    return b && text(b.e, b.scope, depth + 1);
  }
  if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === "join") {
    const arr = unwrap(x.expression.expression);
    if (ts.isArrayLiteralExpression(arr)) {
      const sep = text(x.arguments[0], scope, depth + 1) ?? ",";
      return arr.elements.map((el) => text(el as ts.Expression, scope, depth + 1) ?? "").join(sep);
    }
  }
  return undefined;
}

const propName = (p: ts.ObjectLiteralElementLike): string | undefined =>
  p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : undefined;

function prop(obj: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const p of obj.properties) {
    if (propName(p) !== name) continue;
    if (ts.isPropertyAssignment(p)) return p.initializer;
    if (ts.isShorthandPropertyAssignment(p)) return p.name;
  }
  return undefined;
}

function resolveObject(e: ts.Expression | undefined, scope: Scope, depth = 0): ts.ObjectLiteralExpression | undefined {
  if (!e || depth > 6) return undefined;
  const x = unwrap(e);
  if (ts.isObjectLiteralExpression(x)) return x;
  if (ts.isIdentifier(x)) {
    const b = scope.get(x.text);
    return b && resolveObject(b.e, b.scope, depth + 1);
  }
  // `writeAnnotations({ idempotent: true })`: what the helper returns.
  if (ts.isCallExpression(x) && ts.isIdentifier(x.expression)) {
    const b = scope.get(`fn:${x.expression.text}`);
    return b && resolveObject(b.e, b.scope, depth + 1);
  }
  return undefined;
}

/** A hint's literal value in an annotations object, through its spreads and named constants. */
function hint(e: ts.Expression | undefined, keys: readonly string[], scope: Scope, depth = 0): boolean | undefined {
  if (!e || depth > 6) return undefined;
  const obj = resolveObject(e, scope);
  if (!obj) {
    const x = unwrap(e);
    const b = ts.isIdentifier(x) ? scope.get(x.text) : ts.isCallExpression(x) && ts.isIdentifier(x.expression) ? scope.get(`fn:${x.expression.text}`) : undefined;
    return b ? hint(b.e, keys, b.scope, depth + 1) : undefined;
  }
  for (const key of keys) {
    const v = prop(obj, key);
    if (v && v.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (v && v.kind === ts.SyntaxKind.FalseKeyword) return false;
  }
  for (const p of obj.properties) {
    if (!ts.isSpreadAssignment(p)) continue;
    const found = hint(p.expression, keys, scope, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A zod chain's or a JSON-schema property's description: `null` for an inline schema that has none. */
function paramWords(e: ts.Expression, scope: Scope, depth = 0): ParamWords {
  if (depth > 8) return undefined;
  const x = unwrap(e);
  if (ts.isObjectLiteralExpression(x)) {
    const d = prop(x, "description") ?? prop(x, "describe");
    if (d) return text(d, scope) ?? undefined;
    return x.properties.some((p) => ts.isSpreadAssignment(p)) ? undefined : null;
  }
  if (ts.isIdentifier(x)) {
    const b = scope.get(x.text);
    return b ? paramWords(b.e, b.scope, depth + 1) : undefined;
  }
  if (ts.isCallExpression(x)) {
    const callee = unwrap(x.expression);
    if (ts.isPropertyAccessExpression(callee)) {
      if (callee.name.text === "describe" || callee.name.text === "meta") {
        const arg = x.arguments[0];
        if (callee.name.text === "describe") return text(arg, scope) ?? undefined;
        const meta = arg && resolveObject(arg, scope);
        const d = meta && prop(meta, "description");
        if (d) return text(d, scope) ?? undefined;
      }
      const base = unwrap(callee.expression);
      // `z.string()`: the bottom of a chain that never said what it is.
      if (ts.isIdentifier(base) && base.text === "z") return null;
      return paramWords(callee.expression, scope, depth);
    }
    // A helper such as `uuid("Work item id")`: its first string argument is what it says.
    if (ts.isIdentifier(callee)) {
      for (const arg of x.arguments) {
        const t = text(arg, scope);
        if (t) return t;
      }
    }
  }
  return undefined;
}

/** Each parameter's allowed values, where the schema lists them (`z.enum([...])`, `enum: [...]`). */
type Values = Record<string, string[]>;

const strings = (e: ts.Expression | undefined, scope: Scope): string[] | undefined => {
  if (!e) return undefined;
  const x = unwrap(e);
  if (ts.isIdentifier(x)) {
    const b = scope.get(x.text);
    return b && strings(b.e, b.scope);
  }
  if (!ts.isArrayLiteralExpression(x)) return undefined;
  const out = x.elements.map((el) => (ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el) ? el.text : null));
  return out.every((v): v is string => v !== null) ? out : undefined;
};

/** A parameter's listed values: a zod enum anywhere in its chain, or a JSON-schema `enum`. */
function enumOf(e: ts.Expression, scope: Scope, depth = 0): string[] | undefined {
  if (depth > 8) return undefined;
  const x = unwrap(e);
  if (ts.isObjectLiteralExpression(x)) {
    const items = resolveObject(prop(x, "items"), scope);
    return strings(prop(x, "enum"), scope) ?? (items ? enumOf(items, scope, depth + 1) : undefined);
  }
  if (ts.isIdentifier(x)) {
    const b = scope.get(x.text);
    return b ? enumOf(b.e, b.scope, depth + 1) : undefined;
  }
  if (ts.isCallExpression(x) && ts.isPropertyAccessExpression(x.expression)) {
    const callee = x.expression;
    if (callee.name.text === "enum") return strings(x.arguments[0], scope);
    if (callee.name.text === "array" && x.arguments[0]) return enumOf(x.arguments[0], scope, depth + 1);
    return enumOf(callee.expression, scope, depth);
  }
  return undefined;
}

/** A schema's parameters and their words, from whichever of the suite's shapes it is written in. */
function shapeOf(e: ts.Expression | undefined, scope: Scope, depth = 0, values: Values = {}): Record<string, ParamWords> {
  if (!e || depth > 6) return {};
  const x = unwrap(e);
  if (ts.isIdentifier(x)) {
    const b = scope.get(x.text);
    return b ? shapeOf(b.e, b.scope, depth + 1, values) : {};
  }
  // `schema.shape`
  if (ts.isPropertyAccessExpression(x) && x.name.text === "shape") return shapeOf(x.expression, scope, depth, values);
  if (ts.isCallExpression(x)) {
    const callee = unwrap(x.expression);
    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      if (method === "object" || method === "strictObject" || method === "looseObject") return shapeOf(x.arguments[0], scope, depth + 1, values);
      if (method === "extend" || method === "merge") {
        return { ...shapeOf(callee.expression, scope, depth + 1, values), ...shapeOf(x.arguments[0], scope, depth + 1, values) };
      }
      return shapeOf(callee.expression, scope, depth, values);
    }
    // A helper handed a schema, `...shapeOf(archiveSchema)`: the schema's own shape.
    return x.arguments.length ? shapeOf(x.arguments[0], scope, depth + 1, values) : {};
  }
  if (!ts.isObjectLiteralExpression(x)) return {};
  const properties = resolveObject(prop(x, "properties"), scope);
  if (properties && (prop(x, "type") || prop(x, "required") || x.properties.length <= 3)) return shapeOf(properties, scope, depth + 1, values);
  const out: Record<string, ParamWords> = {};
  for (const p of x.properties) {
    if (ts.isSpreadAssignment(p)) {
      Object.assign(out, shapeOf(p.expression, scope, depth + 1, values));
      continue;
    }
    const name = propName(p);
    if (!name) continue;
    if (ts.isShorthandPropertyAssignment(p)) {
      out[name] = paramWords(p.name, scope);
      const listed = enumOf(p.name, scope);
      if (listed) values[name] = listed;
    } else if (ts.isPropertyAssignment(p)) {
      // Cape's route params: `{ id: { arg: "interactionId", describe: "…" } }`.
      const v = resolveObject(p.initializer, scope);
      const arg = v && text(prop(v, "arg"), scope);
      if (v && arg) out[arg] = text(prop(v, "describe"), scope) ?? undefined;
      else {
        out[name] = paramWords(p.initializer, scope);
        const listed = enumOf(p.initializer, scope);
        if (listed) values[name] = listed;
      }
    }
  }
  return out;
}

/** The schema-bearing keys a definition may carry, across the suite's tool styles. */
const SCHEMA_KEYS = ["inputSchema", "params", "query", "body", "schema", "input", "args", "parameters"];

interface Found {
  title: string;
  description: string;
  params: Record<string, ParamWords>;
  /** The product's `readOnlyHint` (Cape's `hints.readOnly`), where it is written so a parser can read it. */
  readOnly?: boolean;
  values: Values;
}

function fromDefinition(def: ts.ObjectLiteralExpression, scope: Scope): Found {
  const params: Record<string, ParamWords> = {};
  const values: Values = {};
  for (const key of SCHEMA_KEYS) Object.assign(params, shapeOf(prop(def, key), scope, 0, values));
  // Library's `keyedTool({ name, …, properties, required })`: the definition is its own schema.
  Object.assign(params, shapeOf(prop(def, "properties"), scope, 0, values));
  const raw = resolveObject(prop(def, "raw"), scope);
  if (raw) Object.assign(params, shapeOf(prop(raw, "schema"), scope, 0, values));
  const readOnly = hint(prop(def, "annotations"), ["readOnlyHint"], scope) ?? hint(prop(def, "hints"), ["readOnly"], scope);
  return {
    title: text(prop(def, "title"), scope) ?? "",
    description: text(prop(def, "description"), scope) ?? "",
    params,
    values,
    ...(readOnly === undefined ? {} : { readOnly }),
  };
}

/**
 * Admin's `read({ name, … }, handler)`: a definition handed to a helper that adds the annotations itself. The
 * helper's returned object (`{ def: { …def, annotations } }`) says which.
 */
function wrapperHint(def: ts.ObjectLiteralExpression, scope: Scope): { readOnly?: boolean } {
  const call = def.parent;
  if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) return {};
  const b = scope.get(`fn:${call.expression.text}`);
  const made = b && resolveObject(b.e, b.scope);
  if (!made || !b) return {};
  const inner = resolveObject(prop(made, "def"), b.scope);
  const readOnly = hint(prop(inner ?? made, "annotations"), ["readOnlyHint"], b.scope);
  return readOnly === undefined ? {} : { readOnly };
}

/** Every definition-shaped node in a file whose name is one of `wanted`. */
function definitionsIn(path: string, wanted: Set<string>, load: (path: string) => { file: ts.SourceFile; scope: Scope } | undefined): Array<Found & { tool: string }> {
  const parsed = load(path);
  if (!parsed) return [];
  const { file, scope } = parsed;
  const out: Array<Found & { tool: string }> = [];
  const visit = (node: ts.Node): void => {
    // `{ name: "list_deals", description: …, inputSchema: … }`
    if (ts.isObjectLiteralExpression(node)) {
      const name = text(prop(node, "name"), scope);
      if (name && wanted.has(name) && prop(node, "description")) {
        const found = fromDefinition(node, scope);
        out.push({ tool: name, ...found, ...(found.readOnly === undefined ? wrapperHint(node, scope) : {}) });
      }
    }
    // `server.registerTool("list_deals", { … })`, `tool(server, ctx, "list_deals", { … })`
    if (ts.isCallExpression(node)) {
      const args = node.arguments.map(unwrap);
      const at = args.findIndex((a) => (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) && wanted.has(a.text));
      const def = at >= 0 ? args.slice(at + 1).find(ts.isObjectLiteralExpression) : undefined;
      if (def && (prop(def, "description") || prop(def, "title"))) {
        out.push({ tool: (args[at] as ts.StringLiteral).text, ...fromDefinition(def, scope) });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out.map((f) => ({ ...f, file: path }));
}

interface ContractEntry {
  params?: string[];
  required?: string[];
}

/** One product's tools: every contracted name, with the words its definition carries. */
export function productCatalogue(prefix: string): CatalogueTool[] {
  const source = SOURCES[prefix];
  if (!source) throw new Error(`no source named for ${prefix}`);
  if (!inTree(prefix)) return [];
  const contract = JSON.parse(readFileSync(resolve(REPO, source.contract), "utf8")) as Record<string, ContractEntry>;
  const wanted = new Set(Object.keys(contract));
  const found = new Map<string, Found & { file: string }>();
  const parsed = new Map<string, { file: ts.SourceFile; scope: Scope } | undefined>();
  const load = (path: string) => {
    if (!parsed.has(path)) {
      parsed.set(path, undefined);
      const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      parsed.set(path, { file, scope: new Scope(path, file, (p) => load(p)?.scope, source.aliases) });
    }
    return parsed.get(path);
  };
  for (const path of walk(resolve(REPO, source.dir), source.files)) {
    for (const def of definitionsIn(path, wanted, load)) {
      const had = found.get(def.tool);
      // The same name twice (a definition and a test-call table, say): keep the one that says more.
      if (!had || def.description.length + Object.keys(def.params).length > had.description.length + Object.keys(had.params).length) {
        found.set(def.tool, { ...def, file: path.slice(REPO.length + 1) });
      }
    }
  }
  return Object.entries(contract).map(([tool, entry]) => {
    const f = found.get(tool);
    const params = Object.fromEntries((entry.params ?? []).map((p) => [p, f?.params[p]]));
    const values = Object.fromEntries((entry.params ?? []).flatMap((p) => (f?.values[p] ? [[p, f.values[p]!]] : [])));
    return {
      tool,
      title: f?.title ?? "",
      description: f?.description ?? "",
      params,
      values,
      required: entry.required ?? [],
      ...(f?.readOnly === undefined ? {} : { readOnly: f.readOnly }),
      file: f?.file ?? "",
    };
  });
}

/** A catalogue entry as the product would list it, before the gateway prefixes it. */
export function asUpstream(t: CatalogueTool): UpstreamTool {
  const properties = Object.fromEntries(
    Object.entries(t.params).map(([p, words]) => [
      p,
      { type: "string", ...(words ? { description: words } : {}), ...(t.values[p] ? { enum: t.values[p] } : {}) },
    ]),
  );
  return {
    name: t.tool,
    title: t.title,
    description: t.description,
    inputSchema: { type: "object", properties, required: t.required },
    ...(t.readOnly === undefined ? {} : { annotations: { readOnlyHint: t.readOnly } }),
  };
}

/** The whole suite as one gateway connection reaching every app would list it: prefixed, hidden tools gone. */
export function gatewayCatalogue(): UpstreamTool[] {
  return SUITE_PRODUCTS.flatMap((p) => namespaceTools(p.app as AppId, p.prefix, productCatalogue(p.prefix).map(asUpstream)));
}
