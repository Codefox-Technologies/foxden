/** The den library's catalogue for coding agents, in the llms.txt shape: an index
 * (`packages/brand/llms.txt`) and the full reference (`packages/brand/llms-full.txt`).
 * Both are written from the generated props, examples and keyboard tables, so
 * they say what the showroom says and nothing else; the committed files must
 * never go stale. They live in packages/brand because
 * every product reaches that package through its own symlink. */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const brand = resolve(here, '../../packages/brand');
const json = path => JSON.parse(readFileSync(resolve(here, path), 'utf8'));

/** The showroom's pages, in its own order, with the group that says whether a page is a Library family. */
function pages() {
  const source = readFileSync(resolve(here, 'src/pages/pages-list.ts'), 'utf8');
  return [...source.matchAll(/href: "([^"]+)", label: "([^"]+)", group: "([^"]+)"[^\n]*about: "([^"]+)"/g)]
    .map(([, href, label, group, about]) => ({ href, label, group, about }));
}

const oneLine = text => text.replace(/\s+/g, ' ').trim();
const sentence = text => { const t = oneLine(text); return t && !/[.!?]$/.test(t) ? `${t}.` : t; };

export function catalogue() {
  const { components } = json('src/generated/props.json');
  const examples = json('src/generated/examples.json');
  const keyboard = json('src/generated/keyboard.json');
  const all = pages();
  const order = [...all.filter(page => page.group === 'Library'), ...all.filter(page => page.group !== 'Library')];
  const rank = new Map(order.map((page, i) => [page.href, i]));
  // Each component is listed once, under the first Library family that documents it.
  const home = new Map();
  for (const example of [...examples].sort((a, b) => (rank.get(a.page) ?? 1e3) - (rank.get(b.page) ?? 1e3))) {
    if (!home.has(example.key)) home.set(example.key, example);
  }
  const families = order.map(page => ({ page, keys: Object.keys(components).filter(key => home.get(key)?.page === page.href) })).filter(family => family.keys.length);
  const unlisted = Object.keys(components).filter(key => !home.has(key));
  if (unlisted.length) families.push({ page: { href: null, label: 'Not yet documented in the showroom', about: 'Exported components without a showroom example yet.' }, keys: unlisted });

  const importLine = key => {
    const [module, name] = key.split('/');
    return `import { ${name} } from "@brand/react/${module}"; // packages/brand/react/${module}.tsx`;
  };
  const anchor = key => {
    const example = home.get(key);
    return example ? `#${example.page}?section=api-${key.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}` : null;
  };

  const intro = [
    '# The den library',
    '',
    '> The component library every den product (Fennec, Corsac, Pampas, Arctic, Culpeo, Cape, Vulpes and the Admin console) builds its screens from: React modules in `packages/brand/react` written against `fx-*` classes, the kit stylesheets in `packages/brand/css/kit/` (opted into with `css/kit.css` and `data-den="v9"` on the root element), and headless `*-state.ts` modules that hold the behaviour. Generated from the showroom (`tools/den-showroom`) by `npm run props`; do not edit by hand.',
    '',
    'Rules before components: a screen is built from the library, and a piece the library lacks is built into the library, never as one-off product UI. Each React file imports no React default and carries its own JSX dialect; a product reaches it through its committed `packages/brand` symlink (`@/packages/brand/react/*` in the products, `@brand/react/*` in the showroom).',
    '',
    '## Read first',
    '',
    '- [Full reference](llms-full.txt): every component\'s props, keyboard and a typed example.',
    '- The showroom: `cd tools/den-showroom && npm run dev`, then `http://localhost:3031/?product=<id>#<route>`; each component\'s API is at the route and section given below.',
    '',
  ];

  const index = [...intro];
  const full = [...intro.slice(0, 5), '', 'The index of this reference is [llms.txt](llms.txt). Props list each component\'s own props; native attributes and events pass through to the underlying element and are not repeated here.', ''];
  for (const { page, keys } of families) {
    index.push(`## ${page.label}${page.href ? ` (\`${page.href}\`)` : ''}`, '', sentence(page.about), '');
    full.push(`## ${page.label}`, '', sentence(page.about), '');
    for (const key of keys) {
      const info = components[key];
      const deprecated = info.deprecated !== undefined ? ` Deprecated${info.deprecated ? `: ${sentence(info.deprecated)}` : '.'}` : '';
      index.push(`- \`${info.component}\` from \`@brand/react/${info.module}\`: ${sentence(info.comment) || 'No description.'}${deprecated}${anchor(key) ? ` Showroom: \`${anchor(key)}\`.` : ''}`);
      full.push(`### ${info.component}`, '', '```tsx', importLine(key), '```', '');
      if (info.comment) full.push(sentence(info.comment), '');
      if (deprecated) full.push(`**${deprecated.trim()}**`, '');
      const own = info.props.filter(row => !('nativeRef' in row));
      if (own.length) {
        full.push('Props:', '');
        for (const row of own) {
          const bits = [`\`${oneLine(row.type)}\``, row.required ? 'required' : null, row.default !== null ? `default \`${oneLine(row.default)}\`` : null].filter(Boolean).join(', ');
          const gone = row.deprecated !== undefined ? ` Deprecated${row.deprecated ? `: ${sentence(row.deprecated)}` : '.'}` : '';
          full.push(`- \`${row.name}\` (${bits}): ${sentence(row.comment) || 'No description.'}${gone}`);
        }
        full.push('');
      }
      const keys = keyboard[key];
      if (keys) {
        full.push('Keyboard:', '');
        for (const row of keys.keys) full.push(`- ${row.keys.map(chord => chord.join('+')).join(' or ')}: ${sentence(row.does)}`);
        for (const note of [keys.native, ...(keys.notes ?? [])].filter(Boolean)) full.push(`- ${note}`);
        if (keys.apg) full.push(`- Pattern: [WAI-ARIA APG ${keys.apg.name}](${keys.apg.href}).`);
        full.push('');
      }
      const example = home.get(key);
      if (example) full.push(`Example${example.previewKey ? ` (shown with ${example.previewKey.split('/')[1]})` : ''}:`, '', '```tsx', example.code, '```', '');
    }
    index.push('');
  }
  return { index: index.join('\n').replace(/\n+$/, '\n'), full: full.join('\n').replace(/\n+$/, '\n') };
}

export const OUTPUT = { index: resolve(brand, 'llms.txt'), full: resolve(brand, 'llms-full.txt') };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { index, full } = catalogue();
  writeFileSync(OUTPUT.index, index);
  writeFileSync(OUTPUT.full, full);
  console.log(`catalogue: llms.txt ${Math.round(index.length / 1024)} KB, llms-full.txt ${Math.round(full.length / 1024)} KB`);
}
