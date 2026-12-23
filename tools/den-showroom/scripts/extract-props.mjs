/** Generate API documentation from the declarations, never a second props schema. */
import ts from 'typescript';
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Follow only direct prop forwarding, never guess defaults from arbitrary data flow. */
function propDefaults(signature, checker, seen = new Set()) {
  const declaration = signature.declaration;
  const parameter = declaration?.parameters?.[0];
  const defaults = new Map();
  if (!parameter || seen.has(declaration)) return defaults;
  const visited = new Set([...seen, declaration]);
  const locals = new Map();
  const spreads = new Map();
  const type = checker.getTypeAtLocation(parameter);
  const branches = type.isUnion() ? type.types : [type];
  const names = new Set(branches.flatMap(branch => checker.getPropertiesOfType(branch).map(prop => prop.name)));
  const binding = parameter.name;
  if (ts.isIdentifier(binding)) spreads.set(binding.text, names);
  if (ts.isObjectBindingPattern(binding)) {
    const explicit = new Set(binding.elements.filter(el => !el.dotDotDotToken).map(el => el.propertyName?.text ?? el.name.getText()));
    for (const el of binding.elements) {
      if (!ts.isIdentifier(el.name)) continue;
      const name = el.propertyName?.text ?? el.name.text;
      if (el.dotDotDotToken) spreads.set(el.name.text, new Set([...names].filter(name => !explicit.has(name))));
      else locals.set(el.name.text, name);
      if (el.initializer) defaults.set(name, el.initializer.getText());
    }
  }
  function spread(expression, mapping) {
    if (ts.isIdentifier(expression)) for (const name of spreads.get(expression.text) ?? []) mapping.set(name, name);
  }
  function assign(name, expression, mapping) {
    if (expression && ts.isIdentifier(expression) && locals.has(expression.text)) mapping.set(name, locals.get(expression.text));
    else mapping.delete(name); // A literal or computed expression is not forwarded.
  }
  function inherit(callee, mapping) {
    if (!callee || !mapping.size) return;
    for (const [name, value] of propDefaults(callee, checker, visited)) {
      const source = mapping.get(name);
      if (source && !defaults.has(source)) defaults.set(source, value);
    }
  }
  function visit(node) {
    // A callback has its own bindings; matching its names would invent defaults.
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node) && node.arguments[0]) {
      const argument = node.arguments[0];
      const mapping = new Map();
      if (ts.isIdentifier(argument)) spread(argument, mapping);
      if (ts.isObjectLiteralExpression(argument)) for (const prop of argument.properties) {
        if (ts.isSpreadAssignment(prop)) spread(prop.expression, mapping);
        else if (ts.isShorthandPropertyAssignment(prop)) assign(prop.name.text, prop.name, mapping);
        else if (ts.isPropertyAssignment(prop)) assign(prop.name.text, prop.initializer, mapping);
      }
      inherit(checker.getResolvedSignature(node), mapping);
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const mapping = new Map();
      for (const attr of node.attributes.properties) {
        if (ts.isJsxSpreadAttribute(attr)) spread(attr.expression, mapping);
        else assign(attr.name.getText(), attr.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : undefined, mapping);
      }
      inherit(checker.getTypeAtLocation(node.tagName).getCallSignatures()[0], mapping);
    }
    ts.forEachChild(node, visit);
  }
  if (declaration.body) visit(declaration.body);
  return defaults;
}

/** The deprecation convention: a `@deprecated` JSDoc tag on a component or a prop,
 * with the replacement as its text. Absent means current; an empty string means
 * deprecated without a stated replacement. The documentation draws it as a badge. */
function deprecation(symbol, checker) {
  const tag = symbol.getJsDocTags(checker).find(tag => tag.name === 'deprecated');
  return tag ? ts.displayPartsToString(tag.text ?? []).trim().replaceAll('\u2014', ';') : undefined;
}

/** A written type without the member comments an inline object type carries: those are
 * documentation for the member, never part of the type a reader scans in the Type column. */
const commentless = ts.createPrinter({ removeComments: true });
function typeText(type) {
  const text = type.getText();
  if (!/\/\*|\/\//.test(text)) return text;
  return commentless.printNode(ts.EmitHint.Unspecified, type, type.getSourceFile()).replace(/\n\s*/g, ' ');
}

/** The library's component modules, sorted. A module that reads the file system (ShareCard: a link card drawn at
 * build time for next/og) cannot render in a browser, so it has no live specimen to document: it is a build-time
 * asset, described in its own file, and the catalogue leaves it out. */
export function componentFiles(root) {
  return readdirSync(root).filter(f => f.endsWith('.tsx') && !/from ["']node:/.test(readFileSync(resolve(root, f), 'utf8'))).sort().map(f => resolve(root, f));
}

export function extractProps(files, options = {}) {
  const program = ts.createProgram(files, { target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX, strict: true, skipLibCheck: true, ...options });
  const checker = program.getTypeChecker();
  const output = {};
  for (const file of files) {
    const source = program.getSourceFile(file);
    const module = source && checker.getSymbolAtLocation(source);
    if (!module) continue;
    for (let symbol of checker.getExportsOfModule(module)) {
      const name = symbol.name;
      if (!/^[A-Z]/.test(name)) continue;
      if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const declaration = symbol.valueDeclaration;
      if (!declaration) continue;
      const signature = checker.getTypeOfSymbolAtLocation(symbol, declaration).getCallSignatures()[0];
      if (!signature) continue;
      const param = signature.parameters[0];
      const defaults = propDefaults(signature, checker);
      // A component may inherit a contract from a headless module. Document
      // those fields beside the component with JSDoc @property tags, without
      // duplicating or changing the imported type declaration.
      const inheritedComments = new Map();
      for (const tag of symbol.getJsDocTags(checker)) if (tag.name === 'property' || tag.name === 'prop') {
        const text = ts.displayPartsToString(tag.text);
        const match = /^(\w+)\s+(?:-\s*)?([\s\S]+)$/.exec(text);
        if (match) inheritedComments.set(match[1], match[2].trim());
      }
      const type = param && checker.getTypeOfSymbolAtLocation(param, declaration);
      // A union may have properties found in only one branch.
      const branches = type?.isUnion() ? type.types : type ? [type] : [];
      const properties = new Map();
      for (const branch of branches) for (const prop of checker.getPropertiesOfType(branch)) {
        const declarations = prop.declarations ?? [];
        const own = declarations.find(d => !d.getSourceFile().fileName.includes('node_modules'));
        const node = own ?? declarations[0];
        const written = node?.type && typeText(node.type);
        const row = properties.get(prop.name) ?? {
          name: prop.name,
          type: written ?? checker.typeToString(checker.getTypeOfSymbolAtLocation(prop, node ?? declaration), undefined, ts.TypeFormatFlags.NoTruncation),
          required: true,
          default: defaults.get(prop.name) ?? null,
          comment: (ts.displayPartsToString(prop.getDocumentationComment(checker)) || inheritedComments.get(prop.name) || '').replaceAll('\u2014', ';'),
          native: !own,
        };
        const deprecated = deprecation(prop, checker);
        if (deprecated !== undefined && row.deprecated === undefined) row.deprecated = deprecated;
        if (properties.has(prop.name) && written && row.type !== written && !row.type.split(' | ').includes(written)) row.type += ` | ${written}`;
        row.required &&= !(prop.flags & ts.SymbolFlags.Optional);
        properties.set(prop.name, row);
      }
      for (const row of properties.values()) if (branches.some(b => !b.getProperty(row.name))) row.required = false;
      const deprecated = deprecation(symbol, checker);
      output[`${basename(file, '.tsx')}/${name}`] = {
        component: name, module: basename(file, '.tsx'),
        comment: ts.displayPartsToString(symbol.getDocumentationComment(checker)).replaceAll('\u2014', ';'),
        ...(deprecated === undefined ? {} : { deprecated }),
        props: [...properties.values()].sort((a, b) => Number(a.native) - Number(b.native) || a.name.localeCompare(b.name)),
      };
    }
  }
  return output;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(here, '../../packages/brand/react');
  const config = ts.readConfigFile(resolve(here, 'tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, here);
  const files = componentFiles(root);
  const data = extractProps(files, parsed.options);
  mkdirSync(resolve(here, 'src/generated'), { recursive: true });
  // Native DOM declarations repeat hundreds of times. Store each once and keep
  // references in each component, preserving the complete API without duplication.
  const native = [];
  const nativeIndex = new Map();
  for (const component of Object.values(data)) component.props = component.props.map(row => {
    if (!row.native) return row;
    const key = JSON.stringify(row);
    if (!nativeIndex.has(key)) { nativeIndex.set(key, native.length); native.push(row); }
    return { nativeRef: nativeIndex.get(key) };
  });
  writeFileSync(resolve(here, 'src/generated/props.json'), JSON.stringify({ components: data, native }, null, 2) + '\n');
  generateExamples();
  console.log(`props: ${Object.keys(data).length} exported components from ${files.length} modules`);
}

/** Usage and catalogue metadata come from the same typed JSX as the thumbnails. */
function generateExamples() {
  const file = resolve(here, 'src/examples.tsx');
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imports = new Map();
  for (const node of source.statements) if (ts.isImportDeclaration(node)) {
    for (const binding of node.importClause?.namedBindings?.elements ?? []) {
      imports.set(binding.name.text, { name: binding.propertyName?.text ?? binding.name.text, module: node.moduleSpecifier.text });
    }
  }
  const examples = [];
  const functions = new Map(source.statements.filter(ts.isFunctionDeclaration).filter(node => node.name).map(node => [node.name.text, node]));
  function visit(node) {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'example') {
      const [page, section, module, name, jsx] = node.arguments;
      const used = new Map();
      const helpers = new Map();
      function identifiers(child) {
        if (ts.isIdentifier(child) && imports.has(child.text)) {
          const imp = imports.get(child.text);
          const values = used.get(imp.module) ?? new Set();
          values.add(imp.name === child.text ? imp.name : `${imp.name} as ${child.text}`);
          used.set(imp.module, values);
        }
        if (ts.isIdentifier(child) && functions.has(child.text) && child.text !== 'example' && !helpers.has(child.text)) {
          const helper = functions.get(child.text);
          helpers.set(child.text, helper.getText(source));
          identifiers(helper);
        }
        ts.forEachChild(child, identifiers);
      }
      identifiers(jsx);
      const lines = [...used].map(([module, names]) => `import { ${[...names].join(', ')} } from "${module}";`);
      // Place children on separate lines, retaining the original expressions.
      const code = lines.join('\n') + '\n\n' + ([...helpers.values(), jsx.getText(source).replace(/></g, '>\n  <')].join('\n\n'));
      // A part imported under another name ("Fieldset as FormFieldset") is still that export.
      examples.push({ page: page.text, section: section.text, key: `${module.text}/${name.text}`, name: name.text, code, related: [...used].filter(([module]) => module.startsWith('@brand/react/')).flatMap(([module, names]) => [...names].map(name => ({ module: module.replace('@brand/react/', ''), name: name.replace(/ as \w+$/, '') }))) });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  // Document compound parts with their parent example when they have no page
  // of their own, so Table's THead/TBody/Tr/Th/Td stay together.
  // Only library parts count: sample data an example imports from a page is not one.
  const known = new Set(examples.map(item => item.key));
  for (const item of [...examples]) for (const related of item.related) {
    const key = `${related.module}/${related.name}`;
    if (!/^[A-Z]/.test(related.name) || known.has(key)) continue;
    known.add(key);
    examples.push({ ...item, key, name: related.name, previewKey: item.key });
  }
  for (const item of examples) delete item.related;
  writeFileSync(resolve(here, 'src/generated/examples.json'), JSON.stringify(examples, null, 2) + '\n');
  console.log(`usage: ${examples.length} typed examples`);
}
