import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { componentFiles, extractProps } from './extract-props.mjs';
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const examples = JSON.parse(read('src/generated/examples.json'));
const props = JSON.parse(read('src/generated/props.json'));
const routes = [...read('src/pages/pages-list.ts').matchAll(/href: "([^"]+)"/g)].map(match => match[1]);
const pageFile = route => ({ '/navigation': 'navigation-kit', '/tiles': 'figures' }[route] ?? route.slice(1));

test('every catalogue link has a registered page, section, API and importable example', () => {
  const anchors = new Set();
  for (const example of examples) {
    assert.ok(routes.includes(example.page), example.page);
    const source = read(`src/pages/${pageFile(example.page)}.tsx`);
    assert.ok(source.includes(`title="${example.section}"`), `${example.page}: ${example.section}`);
    assert.ok(props.components[example.key], example.key);
    const anchor = `${example.page}/${example.key}`;
    assert.ok(!anchors.has(anchor), `Duplicate anchor: ${anchor}`);
    anchors.add(anchor);
    assert.match(example.code, /import .* from "@brand\/react\//);
    assert.match(example.code, new RegExp(`\\b${example.name}\\b`));
    const preview = example.previewKey ?? example.key;
    assert.ok(examples.some(other => other.key === preview && other.page === example.page), `Missing preview: ${anchor}`);
  }
});

test('every named component section on every registered Library page has usage and generated props', () => {
  const library = [...read('src/pages/pages-list.ts').matchAll(/href: "([^"]+)"[^\n]+group: "Library"/g)].map(match => match[1]);
  assert.ok(library.length > 9, 'Include the newer Library pages');
  const missing = [];
  for (const route of library) {
    const text = read(`src/pages/${pageFile(route)}.tsx`);
    const source = ts.createSourceFile('page.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const imports = new Map();
    for (const node of source.statements) if (ts.isImportDeclaration(node) && node.moduleSpecifier.text.startsWith('@brand/react/')) {
      if (node.importClause?.isTypeOnly) continue;
      for (const el of node.importClause?.namedBindings?.elements ?? []) if (!el.isTypeOnly) {
        const name = el.propertyName?.text ?? el.name.text;
        const key = `${node.moduleSpecifier.text.slice('@brand/react/'.length)}/${name}`;
        if (props.components[key]) imports.set(name, key);
      }
    }
    for (const [, title] of text.matchAll(/<Section title="([^"]+)"/g)) {
      // Match public names even when imported under a plot alias, or written
      // as words in the heading ("Span lanes" and "Time axis").
      for (const name of imports.keys()) {
        const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').split(' ');
        if (!new RegExp(`\\b${words.join('\\s*')}\\b`, 'i').test(title)) continue;
        if (!examples.some(example => example.page === route && example.section === title && example.name === name)) missing.push(`${route}: ${title} needs ${name} documentation`);
      }
    }
    // Components used to compose a specimen may live on another page, but
    // they still need a copyable example and catalogue entry of their own.
    for (const name of imports.keys()) if (!examples.some(example => example.name === name)) missing.push(`${route}: ${name} has no example anywhere`);
  }
  assert.deepEqual(missing, []);
});

test('every exported component and each of its own props has a source description', () => {
  // Inspect current declarations too: stale generated JSON must not hide a
  // newly added undocumented prop when this test runs without `npm run props`.
  const root = new URL('../../../packages/brand/react/', import.meta.url);
  const files = componentFiles(fileURLToPath(root));
  const configPath = fileURLToPath(new URL('../tsconfig.json', import.meta.url));
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, fileURLToPath(new URL('../', import.meta.url)));
  const current = extractProps(files, parsed.options);
  const missing = [];
  for (const [key, info] of Object.entries(current)) {
    if (!info.comment.trim()) missing.push(key);
    for (const row of info.props) if (!row.native && !row.comment.trim()) missing.push(`${key}.${row.name}`);
    assert.equal(props.components[key]?.comment, info.comment, `${key}: regenerate component documentation`);
    for (const row of info.props.filter(row => !row.native)) {
      assert.equal(props.components[key]?.props.find(saved => saved.name === row.name)?.comment, row.comment, `${key}.${row.name}: regenerate prop documentation`);
    }
  }
  assert.deepEqual(missing, [], 'Add JSDoc at the component or own prop declaration; native attributes are exempt');
});

test('the expanded usage pages document every section, including compositions', () => {
  for (const route of ['/charts-kit', '/time-kit', '/files-kit', '/dates-kit', '/layouts-kit', '/navigation']) {
    const source = read(`src/pages/${pageFile(route)}.tsx`);
    for (const [, section] of source.matchAll(/<Section title="([^"]+)"/g)) {
      assert.ok(examples.some(example => example.page === route && example.section === section), `${route}: ${section} has no usage`);
    }
  }
});

test('native prop references resolve, and documentation preserves concrete union branches', () => {
  for (const info of Object.values(props.components)) for (const row of info.props) {
    if ('nativeRef' in row) assert.ok(props.native[row.nativeRef], `${info.component}: invalid native reference`);
    else assert.ok(row.type && typeof row.required === 'boolean');
  }
  const type = props.components['Toggle/ToggleGroup'].props.find(row => row.name === 'type');
  assert.match(type.type, /single/);
  assert.match(type.type, /multiple/);
});

test('every Library family carries do and don\'t guidance on at least one of its components', () => {
  const guided = new Set([...read('src/documentation.tsx').matchAll(/component === '([^']+)'/g)].map(match => match[1]));
  const library = [...read('src/pages/pages-list.ts').matchAll(/href: "([^"]+)"[^\n]+group: "Library"/g)].map(match => match[1]);
  const bare = library.filter(route => !examples.some(example => example.page === route && guided.has(example.name)));
  assert.deepEqual(bare, [], 'Add a Comparison in documentation.tsx');
});
