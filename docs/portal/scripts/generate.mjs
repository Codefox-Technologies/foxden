#!/usr/bin/env node
// Writes the portal's Reference pages from the code, so they cannot drift from it.
//
//   node --experimental-strip-types scripts/generate.mjs           write reference/
//   node --experimental-strip-types scripts/generate.mjs --check   fail if reference/ is not what the code says
//
// Sources, all read from this repository:
//   - each app's settings and sizing: tools/foxden/manifests/<app>.yaml (with _shared.yaml spliced in), the example
//     .env each manifest names (a new install starts from its values; a `#: ` line above a key says what it is for),
//     the compose files' `${KEY:-value}` defaults, and the CLI's own rule for which keys are secret
//   - each app's agent tools: the app's mcp-contract.json, named as the Foxden gateway names them
//   - the suite events: packages/shared/src/contracts/suite-events.ts
//   - the CLI: tools/foxden/src/surface.ts, the words `foxden help` is drawn from
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const PORTAL = fileURLToPath(new URL('../', import.meta.url));
const ROOT = join(PORTAL, '..', '..');
const OUT = join(PORTAL, 'reference');
const check = process.argv.includes('--check');

// The apps, in menu order. `manifest` is the app's id in tools/foxden/manifests; `prefix` is how the Foxden gateway
// names its tools (products/admin/apps/auth/src/suite-mcp/names.ts).
export const APPS = [
  { id: 'fennec', name: 'Fennec', manifest: 'fennec', prefix: 'fennec', contract: 'products/crm/src/mcp/mcp-contract.json' },
  { id: 'arctic', name: 'Arctic', manifest: 'recall', prefix: 'arctic', contract: 'products/arctic/lib/mcp-contract.json' },
  { id: 'corsac', name: 'Corsac', manifest: 'corsac', prefix: 'corsac', contract: 'products/corsac/lib/mcp/mcp-contract.json' },
  { id: 'pampas', name: 'Pampas', manifest: 'pampas', prefix: 'pampas', contract: 'products/pampas/lib/mcp/mcp-contract.json' },
  {
    id: 'culpeo', name: 'Culpeo', manifest: 'communications', prefix: 'culpeo', contract: 'products/communications/lib/mcp/mcp-contract.json',
    // products/communications/lib/mcp/server.ts registers a connector's tools only where the connector is on
    // (lib/connectors.ts: COMMUNICATIONS_CONNECTORS, Slack only by default).
    toolsNote: (names) => {
      const whatsapp = names.filter((n) => n.includes('whatsapp')).length;
      return `The ${whatsapp} tools with \`whatsapp\` in their name are listed only while the WhatsApp connector is on ` +
        `(\`COMMUNICATIONS_CONNECTORS\` names \`whatsapp\`; it is off by default), so a new install offers ${names.length - whatsapp}. ` +
        `The tools with \`slack\` in their name are listed while the Slack connector is on, which it is by default.`;
    },
  },
  { id: 'cape', name: 'Cape', manifest: 'cape', prefix: 'cape', contract: 'products/cape/lib/mcp/mcp-contract.json' },
  { id: 'library', name: 'Vulpes', manifest: 'library', prefix: 'library', contract: 'products/library/lib/mcp/mcp-contract.json' },
  { id: 'swift', name: 'Swift', manifest: 'growth', prefix: 'growth', contract: 'products/growth/lib/mcp/mcp-contract.json' },
  { id: 'sechura', name: 'Sechura', manifest: 'sechura', prefix: 'sechura', contract: 'products/sechura/lib/mcp/mcp-contract.json' },
  { id: 'admin', name: 'Foxden Admin', manifest: 'management', prefix: 'admin', contract: 'products/admin/apps/auth/src/mcp/mcp-contract.json' },
];

const read = (p) => readFileSync(join(ROOT, p), 'utf8');
// The CLI's own rule for a secret-looking key name, which `foxden config` masks and refuses as a value.
const { looksSecretName } = await import(pathToFileURL(join(ROOT, 'tools/foxden/src/secret-names.ts')).href);
const pages = new Map();
const page = (path, frontMatter, body) => {
  const fm = Object.entries(frontMatter)
    .map(([k, v]) => `${k}: ${typeof v === 'string' && /[:#'"]/.test(v) ? JSON.stringify(v) : v}`)
    .join('\n');
  pages.set(path, `---\n${fm}\n---\n\n${body.trim()}\n`);
};
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const table = (head, rows) =>
  [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n');
const GENERATED = 'This page is generated from the code. To change it, change the code it is read from.';

// ---------------------------------------------------------------- settings and sizing, from the CLI manifests
const shared = parse(read('tools/foxden/manifests/_shared.yaml'));
function manifest(id) {
  const m = parse(read(`tools/foxden/manifests/${id}.yaml`));
  m.env = (m.env ?? []).flatMap((row) => (row && row.shared ? shared[row.shared] ?? [] : [row]));
  return m;
}

const KINDS = [
  ['prompted', 'You answer at install', 'The installer asks for these. Change one later with `foxden config set` (a secret with `--stdin`).'],
  ['generated', 'Created at install', 'Random secrets the installer creates. Keep a copy: restoring a backup needs the same values.'],
  ['derived', 'Worked out at install', 'Filled in from your other answers, such as your domain.'],
  ['optional', 'Optional', 'The app works without these. A new install starts each one as it is in the example file, ' +
    'which the **Default** column gives: a value, or the default the app uses while the setting is blank. The installer sets some ' +
    'of them for you (as it does for who manages people when Foxden Admin is installed too). Change one with `foxden config set`; ' +
    '`foxden config unset` puts back the default.'],
  ['fixed', 'Set by Foxden', 'The same on every install. Do not change these.'],
  ['immutable', 'Set once', 'Written at install and never changed afterwards.'],
  ['unmanaged', 'Set by you', 'The installer does not manage these. It writes some of them itself: the links to the other apps installed ' +
    'on the same server, who manages people when Foxden Admin is installed too, and your backup answers. The rest are yours to set with ' +
    '`foxden config set` when a page of this guide or the app asks for one. The **Default** column gives what a new install starts ' +
    'with: a value, or the default the app uses while the setting is blank.'],
];
// The kinds whose value the installer writes, so a default says nothing about them.
const SET_AT_INSTALL = new Set(['prompted', 'generated', 'derived', 'immutable']);

/**
 * What the example `.env` the manifest names says about each key. Its values are what a new install starts from. A `#: `
 * line directly above a key describes it, here and in `foxden settings`; a trailing `Default: ...` names what the app
 * does while the key is blank.
 */
function example(path) {
  const values = {};
  const about = {};
  let notes = [];
  for (const line of read(path).split('\n')) {
    if (line.startsWith('#:')) { notes.push(line.slice(2).trim()); continue; }
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (m) {
      const raw = m[2].trim();
      const quoted = /^(["'])(.*)\1/.exec(raw);
      // Unquoted, a `#` at the start or after a space opens a comment, as Compose reads the file.
      values[m[1]] = quoted ? quoted[2] : raw.replace(/(^|\s+)#.*$/, '').trim();
      if (notes.length) about[m[1]] = notes.join(' ');
    }
    notes = [];
  }
  return { values, about };
}

/** The `${KEY:-value}` defaults in the compose files an app runs, the first one for each key. */
function composeDefaults(m) {
  const out = {};
  for (const f of m.stack.composeFiles) {
    for (const [, key, value] of read(join(m.productPath, f)).matchAll(/\$\{([A-Z][A-Z0-9_]*):-([^}]*)\}/g)) {
      if (!(key in out)) out[key] = value;
    }
  }
  return out;
}

/** Where an install answer comes from: the CLI's value catalogue (tools/foxden/src/env/sources.json), which
 * `foxden env` and `foxden config list --json` also read. The provider page, then what leaving it blank does. */
const SOURCES = JSON.parse(read('tools/foxden/src/env/sources.json')).answers;
function whereFrom(answerKey) {
  const s = SOURCES[answerKey];
  if (!s) return '';
  const where = s.url ? `[${new URL(s.url).host}](${s.url})` : s.from;
  return s.blank ? `${where}. Blank: ${s.blank}` : where;
}

const undescribed = [];
for (const app of APPS) {
  const m = manifest(app.manifest);
  const { values: starts, about: notes } = example(m.envExample);
  const fromCompose = composeDefaults(m);
  // The rows, each kind's own and then the unmanaged keys; secret as `foxden config` decides it (commands/config.ts `classify`).
  // Pulse's keys are left out: Pulse is Codefox's own and not part of the suite a reader installs. So is the classifier
  // vendor's key, which no released app calls.
  const rows = [
    ...m.env.filter(Boolean).map((r) => ({ ...r, secret: r.secret === true || r.kind === 'generated' || looksSecretName(r.key) })),
    ...(m.unmanaged ?? []).map((key) => ({ key, kind: 'unmanaged', secret: looksSecretName(key) })),
  ]
    .filter((r) => !r.key.split('_').some((w) => w === 'PULSE') && r.key !== 'TYPESAFE_API_KEY')
    .map((r) => {
      const note = notes[r.key] ?? r.about ?? '';
      const said = /\s*Default:\s*(.+?)\.?$/.exec(note);
      const what = said ? note.slice(0, said.index).trim() : note;
      if (!what) undescribed.push(`${m.envExample}: ${r.key}`);
      const value = starts[r.key];
      const compose = fromCompose[r.key];
      const fallback = value && !r.secret ? `\`${value}\`` : said ? said[1] : compose ? `\`${compose}\`` : 'Unset';
      return { ...r, what, fallback };
    });
  const sections = [];
  for (const [kind, label, says] of KINDS) {
    const these = rows.filter((r) => r.kind === kind);
    if (these.length === 0) continue;
    const head = ['Setting', 'Secret'];
    const cols = [(r) => `\`${r.key}\``, (r) => (r.secret ? 'Yes' : '')];
    if (these.some((r) => r.prompt)) {
      head.push('What the installer asks');
      cols.push((r) => r.prompt ?? '');
    }
    head.push('What it is for');
    cols.push((r) => r.what);
    if (kind === 'prompted') {
      head.push('Where to get it');
      cols.push((r) => whereFrom(r.answerKey));
    }
    if (!SET_AT_INSTALL.has(kind)) {
      head.push('Default');
      cols.push((r) => r.fallback);
    }
    sections.push(`## ${label}\n\n${says}\n\n` + table(head, these.map((r) => cols.map((c) => c(r)))));
  }
  page(
    `settings/${app.id}.md`,
    { title: `${app.name} settings`, type: 'reference', generated: `tools/foxden/manifests/${app.manifest}.yaml`, order: 10 },
    `# ${app.name} settings\n\n${GENERATED}\n\nThese are the settings in ${app.name}'s \`.env\` file on your server: ` +
      `the ones \`foxden init\` asks for or creates, and the ones you set yourself. ` +
      `Read one with \`foxden config get <KEY>\` (add \`--reveal\` for a secret). Change one you set with ` +
      `\`foxden config set <KEY> <value>\`, or for a secret \`foxden config set <KEY> --stdin\`. ` +
      `\`foxden config list --json\` says, key by key, whether it is yours to set.\n\n${sections.join('\n\n')}`,
  );
}
if (undescribed.length) {
  console.error('Every setting needs a `#: ` line above it in its example .env, saying what it is for:');
  for (const u of undescribed) console.error(`  ${u}`);
  process.exit(1);
}
page(
  'settings/index.md',
  { title: 'Settings', type: 'reference', generated: 'tools/foxden/manifests', order: 20 },
  `# Settings\n\n${GENERATED}\n\nThe settings each app reads from its \`.env\` file on your server, grouped by who sets them. ` +
    `These are server settings; what people change on the apps' own screens is described with each app.\n\n` +
    APPS.map((a) => `- [${a.name} settings](./${a.id})`).join('\n'),
);

const sizingRows = [];
const addsRows = [];
for (const app of APPS) {
  const m = manifest(app.manifest);
  for (const t of m.sizing?.tiers ?? []) {
    sizingRows.push([app.name, t.id, t.vcpu, t.ramGb, t.diskGb]);
    addsRows.push([app.name, t.id, t.adds.vcpu, t.adds.ramGb, t.adds.diskGb]);
  }
}
const box = parse(read('tools/foxden/manifests/_box.yaml')).shared;
page(
  'sizing.md',
  { title: 'Server sizes', type: 'reference', generated: 'tools/foxden/manifests', order: 30 },
  `# Server sizes\n\n${GENERATED}\n\nThe smallest server each app needs on its own, per size the installer offers. Disk is ` +
    `the free space under \`/opt\`, where the apps and their data live.\n\n` +
    table(['App', 'Size', 'vCPU', 'RAM (GB)', 'Disk free under /opt (GB)'], sizingRows) +
    `\n\n## Apps on one server\n\nApps installed together share part of the server: the operating system, Docker, one ` +
    `database server, one updater, the web entrance and some room to spare. A server carries that part once, ` +
    `${box.vcpu} vCPU, ${box.ramGb} GB RAM and ${box.diskGb} GB of disk, and each app adds what the table below says. ` +
    `The server needs that total, and never less than the largest of the apps' own sizes above. Arctic adds one ` +
    `meeting's share whatever its size: each further meeting starts only when the server has the memory and CPU free ` +
    `at that moment. Foxden Admin counts too: ` +
    `the installer adds it whenever you pick two or more apps. \`foxden init\` checks your server against these numbers ` +
    `before it installs anything, and refuses an app that would not fit; \`foxden cloud\` rents the cheapest server ` +
    `that meets them.\n\n` +
    table(['App', 'Size', 'vCPU it adds', 'RAM it adds (GB)', 'Disk it adds (GB)'], addsRows),
);

// ---------------------------------------------------------------- agent tools, from each app's MCP contract
const { ROLE_COPY } = await import(pathToFileURL(join(ROOT, 'packages/shared/src/access/copy.ts')).href);
const LEVEL_WORDS = { agent: ROLE_COPY.member.label, lead: 'Team lead', admin: ROLE_COPY.admin.label };
for (const app of APPS) {
  const contract = JSON.parse(read(app.contract));
  // Like Pulse's settings above, a tool for Pulse is left out: Fennec hides it where Pulse is not set up
  // (products/crm/src/modules/settings/integrations.ts, `pulse_handoff`), which is every install a reader runs.
  const names = Object.keys(contract).filter((n) => !/(^|_)pulse(_|$)/.test(n)).sort();
  // A contract that records the level each tool needs (Cape's `role`) gets a column for it, in the words the screens
  // use: packages/shared/src/access/copy.ts (`ROLE_COPY`) and Cape's own Team lead (products/cape/lib/role-words.ts).
  const byLevel = names.some((n) => contract[n].role);
  const rows = names.map((n) => {
    const t = contract[n];
    const req = new Set(t.required ?? []);
    const params = (t.params ?? []).map((p) => (req.has(p) ? `**${p}**` : p)).join(', ');
    const row = [`\`${app.prefix}_${n}\``, params || 'none'];
    if (byLevel) row.push(LEVEL_WORDS[t.role] ?? t.role ?? '');
    return row;
  });
  page(
    `agent-tools/${app.id}.md`,
    { title: `${app.name} agent tools`, type: 'reference', generated: app.contract, order: 10 },
    `# ${app.name} agent tools\n\n${GENERATED}\n\nThese are the tools ${app.name} offers to AI agents. An agent reaches them through the Foxden ` +
      `gateway, under the names below. Parameters in bold are required.` +
      (byLevel ? ` An agent sees only the tools its person's level in ${app.name} allows: the **Who** column names the level each needs.` : '') +
      (app.toolsNote ? ` ${app.toolsNote(names)}` : '') +
      ` A connection that is read-only, or narrowed to some apps, reaches fewer of them: see [The AI gateway](/connect/gateway).\n\n` +
      table(byLevel ? ['Tool', 'Parameters', 'Who'] : ['Tool', 'Parameters'], rows),
  );
}
page(
  'agent-tools/index.md',
  { title: 'Agent tools', type: 'reference', generated: 'docs/portal/scripts/generate.mjs', order: 40 },
  `# Agent tools\n\n${GENERATED}\n\nThe tools each app offers an AI agent through the Foxden gateway. ` +
    `The gateway's own \`foxden_\` tools, which every connection has, are on [The AI gateway](/connect/gateway).\n\n` +
    APPS.map((a) => `- [${a.name} agent tools](./${a.id})`).join('\n'),
);

// ---------------------------------------------------------------- suite events, from the catalogue
{
  const src = read('packages/shared/src/contracts/suite-events.ts');
  const start = src.indexOf('export const SUITE_EVENT_CATALOGUE');
  const end = src.indexOf('} as const;', start);
  const block = src.slice(start, end);
  // The text of the `{...}` or `(...)` that opens at `from`, comments removed.
  const balanced = (text, from) => {
    const open = text[from];
    const close = open === '{' ? '}' : ')';
    let depth = 0;
    for (let i = from; i < text.length; i++) {
      if (text[i] === open) depth++;
      else if (text[i] === close && --depth === 0) return text.slice(from + 1, i);
    }
    throw new Error('suite-events.ts: unbalanced catalogue entry; the generator needs updating');
  };
  // The keys of the z.object({...}) after `name:` in an entry, top level only.
  const objectKeys = (entry, name) => {
    const at = entry.search(new RegExp(`\\b${name}:\\s*z\\s*\\.object\\(\\{`));
    if (at < 0) return [];
    const body = balanced(entry, entry.indexOf('{', at)).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const keys = [];
    let depth = 0;
    for (const m of body.matchAll(/[{}()[\]]|(\w+)\s*:/g)) {
      if ('{(['.includes(m[0])) depth++;
      else if ('})]'.includes(m[0])) depth--;
      else if (depth === 0) keys.push(m[1]);
    }
    return keys;
  };
  const rows = [];
  for (const m of block.matchAll(/"([a-z]+(?:\.[a-z_]+)+)":\s*\{/g)) {
    const entry = balanced(block, m.index + m[0].length - 1);
    const product = /product:\s*"(\w+)"/.exec(entry)?.[1];
    const describe = /describe:\s*"((?:[^"\\]|\\.)*)"/.exec(entry)?.[1];
    if (!product || describe === undefined) throw new Error(`suite-events.ts: ${m[1]} has no product or describe; the generator needs updating`);
    const app = APPS.find((a) => a.prefix === product)?.name ?? product;
    const list = (keys) => keys.map((k) => `\`${k}\``).join(', ');
    rows.push([`\`${m[1]}\``, app, describe.replace(/\\"/g, '"'), list(objectKeys(entry, 'subject')), list(objectKeys(entry, 'data'))]);
  }
  if (rows.length === 0) throw new Error('suite-events.ts: no catalogue entries found; the generator needs updating');
  // The headers a delivery carries: the ones signEventDelivery names, resolved where each is declared.
  const declared = new Map();
  for (const file of ['suite-events.ts', 'hmac.ts', 'feed-client.ts']) {
    for (const m of read(`packages/shared/src/contracts/${file}`).matchAll(/export const (\w+_HEADER) = "([^"]+)"/g)) declared.set(m[1], m[2]);
  }
  const signer = src.slice(src.indexOf('export function signEventDelivery'));
  const signs = balanced(signer, signer.indexOf('{', signer.indexOf(')')));
  const headers = [...new Set([...signs.matchAll(/\b([A-Z_]+_HEADER)\b/g)].map((m) => m[1]))].map((n) => declared.get(n)).filter(Boolean);
  if (headers.length === 0) throw new Error('suite-events.ts: signEventDelivery names no headers; the generator needs updating');
  const words = headers.map((h) => `\`${h}\``);
  page(
    'events.md',
    { title: 'Events', type: 'reference', generated: 'packages/shared/src/contracts/suite-events.ts', order: 50 },
    `# Events\n\n${GENERATED}\n\nThe events Foxden can send to a webhook you subscribe in Foxden Admin. Each event carries the ids of the ` +
      `records it is about, never their content: read the record through the app or its agent tools. **Record ids** are the keys of its ` +
      `\`subject\`, and **Facts** the keys of its \`data\`.\n\n` +
      table(['Event', 'App', 'When', 'Record ids', 'Facts'], rows) +
      `\n\nEach delivery is a signed POST carrying ${words.slice(0, -1).join(', ')} and ${words.at(-1)}. ` +
      `To check one, see [Receive suite events by webhook](/connect/events).`,
  );
}

// ---------------------------------------------------------------- the CLI, from its list of words
{
  const { COMMANDS, OLD_WORDS } = await import(pathToFileURL(join(ROOT, 'tools/foxden/src/surface.ts')).href);
  const GROUPS = [['apps', 'Your apps'], ['server', 'Your server, and help']];
  const upper = (text) => text.charAt(0).toUpperCase() + text.slice(1);
  const code = (word) => `\`foxden ${word}\``;
  const sections = GROUPS.map(([group, title]) => {
    const rows = COMMANDS.filter((c) => c.group === group).map((c) => [
      `\`foxden ${c.word}${c.takes ? ` ${c.takes}` : ''}\``,
      upper(c.line),
      (c.subcommands ?? []).map((s) => `\`${s}\``).join(', '),
    ]);
    return `## ${title}\n\n` + table(['Command', 'What it is for', 'Second words'], rows);
  });
  const old = Object.entries(OLD_WORDS).filter(([, o]) => o.now !== '' && !o.now.startsWith('--')).map(([word, o]) => [code(word), code(o.now)]);
  page(
    'cli.md',
    { title: 'foxden command line', type: 'reference', generated: 'tools/foxden/src/surface.ts', order: 5 },
    `# foxden command line\n\n${GENERATED}\n\n\`foxden\` on its own is the place to start: it installs Foxden, or shows how your server is doing and ` +
      `what you can do. \`foxden help <command>\` says more about one command, and \`foxden help options\` lists what every command takes.\n\n` +
      `An app is a plain word after the command: \`foxden logs customers\`. From another computer, name the server once with ` +
      `\`foxden server add\`, or for one command with \`--server\`. For scripts and assistants every command takes \`--json\`.\n\n` +
      `${sections.join('\n\n')}\n\n## Words from before\n\nThese still work, so a script that uses them needs no change.\n\n` +
      table(['Before', 'Now'], old),
  );
}

page(
  'index.md',
  { title: 'Reference', type: 'section', generated: 'docs/portal/scripts/generate.mjs' },
  `# Reference\n\nFacts to look up, generated from the code.\n\n` +
    `- [foxden command line](./cli)\n- [Settings](./settings/)\n- [Server sizes](./sizing)\n- [Agent tools](./agent-tools/)\n- [Events](./events)`,
);

// ---------------------------------------------------------------- write, or compare
function existing(dir, base = dir, acc = new Map()) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) existing(p, base, acc);
    else if (e.name.endsWith('.md')) acc.set(relative(base, p), readFileSync(p, 'utf8'));
  }
  return acc;
}

if (check) {
  const have = existing(OUT);
  const stale = [...pages].filter(([p, body]) => have.get(p) !== body).map(([p]) => p);
  const extra = [...have.keys()].filter((p) => !pages.has(p));
  if (stale.length || extra.length) {
    console.error('reference/ is not what the code says. Run: pnpm run generate');
    for (const p of stale) console.error(`  out of date: reference/${p}`);
    for (const p of extra) console.error(`  not generated: reference/${p}`);
    process.exit(1);
  }
  console.log(`reference: ${pages.size} pages match the code`);
} else {
  rmSync(OUT, { recursive: true, force: true });
  for (const [p, body] of pages) {
    mkdirSync(dirname(join(OUT, p)), { recursive: true });
    writeFileSync(join(OUT, p), body);
  }
  console.log(`reference: wrote ${pages.size} pages`);
}
