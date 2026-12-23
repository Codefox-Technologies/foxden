#!/usr/bin/env node
// Holds every portal page to the writing rules in contribute/write-docs.md that a machine can check.
// Run by `pnpm run check`; prints each problem as path:line and exits 1 when there is one.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const PORTAL = fileURLToPath(new URL('../', import.meta.url));
const TYPES = new Set(['quickstart', 'tutorial', 'task', 'concept', 'reference', 'troubleshooting', 'outsider', 'release', 'home', 'section']);
const MODES = new Set(['connected', 'alone', 'both']);
// Who a page is for: the level words the screens use, then the readers outside the apps.
const WHO = new Set(['Can use', 'Can manage', 'Team lead', 'Owner', 'Operator', 'Developer', 'Everyone']);
// Words the style guides agree a reader can do without (Google, Microsoft and GitLab style guides).
const BANNED = ['simply', 'just', 'please', 'obviously', 'easy', 'easily', 'currently', 'via', 'e.g.', 'i.e.'];
const BANNED_TITLES = ['overview', 'introduction', 'how it works', 'miscellaneous', 'important notes'];
// Old names that the screens are moving away from; the docs use the decided names (Vulpes, Foxden Admin).
const OLD_NAMES = [/\bCodefox Admin\b/];

const problems = [];
const say = (file, line, msg) => problems.push(`${relative(PORTAL, file)}:${line}: ${msg}`);

function walk(dir, acc = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.vitepress', 'scripts', 'public'].includes(e.name) || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name.endsWith('.md')) acc.push(p);
  }
  return acc;
}

for (const file of walk(PORTAL)) {
  const text = readFileSync(file, 'utf8');
  const fm = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!fm) { say(file, 1, 'no front matter: every page needs at least title and type'); continue; }
  const field = (k) => fm[1].match(new RegExp(`^${k}:\\s*(.*)$`, 'm'))?.[1]?.replace(/^["']|["']$/g, '');
  const title = field('title');
  const type = field('type');
  if (!title) say(file, 1, 'front matter has no title');
  if (!type) say(file, 1, 'front matter has no type');
  else if (!TYPES.has(type)) say(file, 1, `type "${type}" is not one of ${[...TYPES].join(', ')}`);
  const mode = field('mode');
  if (mode && !MODES.has(mode)) say(file, 1, `mode "${mode}" is not connected, alone or both`);
  const who = field('who');
  if (who && !WHO.has(who)) say(file, 1, `who "${who}" is not one of ${[...WHO].join(', ')}`);
  if (title && BANNED_TITLES.includes(title.toLowerCase())) say(file, 1, `"${title}" says nothing about the page: name what it covers`);

  const generated = Boolean(field('generated'));
  let inCode = false;
  text.split('\n').forEach((line, i) => {
    const n = i + 1;
    if (/^\s*```/.test(line)) { inCode = !inCode; return; }
    if (inCode) return;
    if (line.includes('—')) say(file, n, 'em dash: use a comma, colon, semicolon, brackets or two sentences');
    if (generated) return;
    const prose = line.replace(/`[^`]*`/g, '').replace(/\]\([^)]*\)/g, ']');
    for (const w of BANNED) {
      const re = new RegExp(`(^|[^\\w])${w.replace('.', '\\.')}([^\\w]|$)`, 'i');
      if (re.test(prose)) say(file, n, `"${w}": cut it, or say what you mean`);
    }
    for (const re of OLD_NAMES) if (re.test(prose)) say(file, n, `old name ${re.source.replace(/\\b/g, '')}: write Vulpes or Foxden Admin`);
    if (/^#{1,6} /.test(line) && /\]\(/.test(line)) say(file, n, 'a heading holds no link');
    if (/\[(here|click here|this page|link)\]\(/i.test(line)) say(file, n, 'link text says where it goes: use the page title');
  });
}

if (problems.length) {
  console.error(problems.join('\n'));
  console.error(`\nlint: ${problems.length} problem${problems.length === 1 ? '' : 's'}`);
  process.exit(1);
}
console.log('lint: every page follows the writing rules');
