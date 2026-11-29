// Smart ⌘K, the palette's side: the client for Admin's POST /api/palette, the schema-to-form mapping, safe links in
// somebody else's text, and Ask Codefox's side of the Culpeo agent's embed protocol. The pure modules are imported as they are; the words are read
// from the source, so a sentence with an em dash or a colour with a hex fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { productInTree } from './in-tree.mjs';
import { errorText, linkify, safeHref } from '../react/palette-text.ts';
import { JSON_FIELD, buildArguments, formFor, nameAsWords } from '../react/palette-form.ts';
import {
  ASK_TEXT_LIMIT,
  CODEFOX_AGENT,
  agentFrameUrl,
  agentPageUrl,
  agentStorageKey,
  askMessage,
  asksFirst,
  parseFrameMessage,
  readAgentToken,
  recallAsking,
  rememberAsking,
  writeAgentToken,
} from '../react/palette-ask.ts';
import { isWriteEffect, paletteCall, paletteEndpoint, parseAskAgent, parseQueryEvent, queryEverything, runAction, warmPalette } from '../react/palette-codefox.ts';
import { PALETTE_MESSAGES } from '../react/messages/palette.ts';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('a refusal in an app\'s JSON envelope shows its message, anything else as it came', () => {
  assert.equal(errorText('{"error":{"code":"bug_reporting_not_configured","message":"Bug reports are not set up on this server."}}'), 'Bug reports are not set up on this server.');
  assert.equal(errorText('Resource not found'), 'Resource not found');
  assert.equal(errorText('{"error":"not_configured"}'), '{"error":"not_configured"}');
  assert.equal(errorText('{"error":{"message":"  "}}'), '{"error":{"message":"  "}}');
});

test('only http and https are ever live links', () => {
  assert.equal(safeHref('https://fennec.example.com/deals/1?x=1'), 'https://fennec.example.com/deals/1?x=1');
  assert.equal(safeHref('http://localhost:3000/a'), 'http://localhost:3000/a');
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', '//evil.example', '/relative', 'ftp://x', '', null, undefined, 42]) {
    assert.equal(safeHref(bad), null, String(bad));
  }
  assert.equal(safeHref(`https://x.example/${'a'.repeat(2100)}`), null);
});

test('linkify finds bare URLs and [text](url), and leaves the rest as text', () => {
  assert.deepEqual(linkify('See https://a.example/x. Then done'), [
    { type: 'text', text: 'See ' },
    { type: 'link', text: 'https://a.example/x', href: 'https://a.example/x' },
    { type: 'text', text: '. Then done' },
  ]);
  assert.deepEqual(linkify('Open [the deal](https://f.example/deals/9) now'), [
    { type: 'text', text: 'Open ' },
    { type: 'link', text: 'the deal', href: 'https://f.example/deals/9' },
    { type: 'text', text: ' now' },
  ]);
  // An unsafe target is never a link, and its words survive as written.
  const unsafe = linkify('[click](javascript:alert(1)) and <img src=x onerror=alert(1)>');
  assert.ok(unsafe.every((t) => t.type === 'text'));
  assert.equal(unsafe.map((t) => t.text).join(''), '[click](javascript:alert(1)) and <img src=x onerror=alert(1)>');
  // A closing bracket of the sentence is not the address; a wikipedia one is.
  assert.equal(linkify('(see https://a.example/x)')[1].href, 'https://a.example/x');
  assert.equal(linkify('https://en.wikipedia.org/wiki/Fox_(film)')[0].href, 'https://en.wikipedia.org/wiki/Fox_(film)');
  assert.deepEqual(linkify(''), []);
  // A URL inside a [text](url) is taken once.
  assert.equal(linkify('[https://a.example](https://a.example)').length, 1);
});

test('a schema becomes a form: scalars, enums and string lists', () => {
  const form = formFor({
    type: 'object',
    required: ['title', 'amount'],
    properties: {
      title: { type: 'string', title: 'Deal title', description: 'What it is called' },
      amount: { type: 'integer' },
      rate: { type: 'number' },
      open: { type: 'boolean' },
      stage: { enum: ['lead', 'won'] },
      tags: { type: 'array', items: { type: 'string' } },
      note: { type: ['string', 'null'] },
    },
  });
  assert.equal(form.mode, 'fields');
  assert.deepEqual(form.fields.map((f) => [f.name, f.kind, f.required]), [
    ['title', 'string', true], ['amount', 'integer', true], ['rate', 'number', false], ['open', 'boolean', false],
    ['stage', 'enum', false], ['tags', 'list', false], ['note', 'string', false],
  ]);
  assert.equal(form.fields[0].label, 'Deal title');
  assert.equal(form.fields[1].label, 'Amount');
  // A schema's description is written for a model: the form keeps none of it.
  assert.equal(form.fields.some((f) => 'description' in f), false);
  assert.deepEqual(['stage_id', 'dealId', 'due-at', 'q'].map(nameAsWords), ['Stage id', 'Deal id', 'Due at', 'Q']);
  assert.deepEqual(form.fields[4].options, ['lead', 'won']);
});

test('anything more complex is one JSON box; no properties is no fields', () => {
  for (const schema of [
    { type: 'object', properties: { filter: { type: 'object' } } },
    { type: 'object', properties: { rows: { type: 'array', items: { type: 'object' } } } },
    { type: 'object', properties: { x: { anyOf: [{ type: 'string' }, { type: 'number' }] } } },
    { type: 'object', properties: { x: { type: 'array', items: { type: 'number' } } } },
    { type: 'array' },
    { type: 'object', properties: Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`f${i}`, { type: 'string' }])) },
  ]) assert.equal(formFor(schema).mode, 'json', JSON.stringify(schema).slice(0, 60));
  // An optional property its tool marks deprecated is never asked of a person (Cape's Report a problem keeps
  // context and screenshots for callers that send them); without the mark, the call stays one JSON box.
  const properties = {
    description: { type: 'string' }, steps: { type: 'string' }, kind: { type: 'string', enum: ['bug', 'feature'] },
    context: { type: 'object', deprecated: true }, screenshots: { type: 'array', items: { type: 'object' }, deprecated: true },
  };
  const report = formFor({ type: 'object', required: ['description'], properties });
  assert.equal(report.mode, 'fields');
  assert.deepEqual(report.fields.map((f) => [f.name, f.required]), [['description', true], ['steps', false], ['kind', false]]);
  assert.equal(formFor({ type: 'object', required: ['description', 'context'], properties }).mode, 'json');
  assert.equal(formFor({ type: 'object', properties: { ...properties, context: { type: 'object' } } }).mode, 'json');
  assert.deepEqual(formFor({ type: 'object' }), { mode: 'fields', fields: [] });
  assert.deepEqual(formFor(undefined), { mode: 'fields', fields: [] });
  assert.deepEqual(formFor({ type: 'object', properties: {}, required: [] }), { mode: 'fields', fields: [] });
});

test('values become typed arguments, and a bad value names its field', () => {
  const form = formFor({
    type: 'object',
    required: ['title'],
    properties: { title: { type: 'string' }, qty: { type: 'integer' }, rate: { type: 'number' }, open: { type: 'boolean' }, stage: { enum: [1, 2] }, tags: { type: 'array', items: { type: 'string' } } },
  });
  assert.deepEqual(buildArguments(form, { title: ' Acme ', qty: '3', rate: '0.5', open: 'false', stage: '2', tags: 'a, b,, c ' }), {
    ok: true,
    arguments: { title: 'Acme', qty: 3, rate: 0.5, open: false, stage: 2, tags: ['a', 'b', 'c'] },
  });
  assert.deepEqual(buildArguments(form, { title: 'x' }), { ok: true, arguments: { title: 'x' } });
  assert.deepEqual(buildArguments(form, {}), { ok: false, problem: { field: 'title', reason: 'required' } });
  assert.deepEqual(buildArguments(form, { title: 'x', qty: '2.5' }), { ok: false, problem: { field: 'qty', reason: 'integer' } });
  assert.deepEqual(buildArguments(form, { title: 'x', rate: 'abc' }), { ok: false, problem: { field: 'rate', reason: 'number' } });
  const json = formFor({ type: 'object', required: ['id'], properties: { filter: { type: 'object' }, id: { type: 'string' } } });
  assert.deepEqual(buildArguments(json, { [JSON_FIELD]: '{"id":"7","filter":{"a":1}}' }), { ok: true, arguments: { id: '7', filter: { a: 1 } } });
  assert.equal(buildArguments(json, { [JSON_FIELD]: '{nope' }).problem.reason, 'json');
  assert.equal(buildArguments(json, { [JSON_FIELD]: '[1]' }).problem.reason, 'json');
  assert.equal(buildArguments(json, { [JSON_FIELD]: '{}' }).problem.reason, 'required');
});

test('the Ask row leads for three words or a question mark, and sits lower otherwise', () => {
  assert.equal(asksFirst('who owns the acme deal'), true);
  assert.equal(asksFirst('acme?'), true);
  assert.equal(asksFirst('  acme  '), false);
  assert.equal(asksFirst('acme deal'), false);
  assert.equal(asksFirst(''), false);
});

const memoryStore = () => {
  const map = new Map();
  return { get: (k) => map.get(k) ?? null, set: (k, v) => (map.set(k, v), true), remove: (k) => void map.delete(k), map };
};

test('Ask Codefox opens Codefox\'s own Culpeo agent: its frame, and its hosted page for a new tab', () => {
  assert.deepEqual(CODEFOX_AGENT, { origin: 'https://agent.codefox.ai', inbox: 'general' });
  assert.equal(agentFrameUrl(CODEFOX_AGENT), 'https://agent.codefox.ai/embed/general');
  assert.equal(agentPageUrl({ origin: 'https://agent.example.com/', inbox: 'help desk' }), 'https://agent.example.com/chat/help%20desk');
  // The site's own widget is wired to the same instance and inbox.
  if (productInTree('products/web/')) assert.match(read('../../../products/web/index.html'), /src="https:\/\/agent\.codefox\.ai\/embed\.js" data-inbox="general"/);
});

test('the question goes to the frame as the frame takes it, and nothing goes when there is nothing to ask', () => {
  assert.deepEqual(askMessage('  how do I connect Claude?  '), { type: 'ask', text: 'how do I connect Claude?' });
  assert.equal(askMessage('   '), null);
  assert.equal(askMessage('x'.repeat(900)).text.length, ASK_TEXT_LIMIT);
});

test('only the frame messages the palette acts on are read, and a malformed token is never kept', () => {
  assert.deepEqual(parseFrameMessage({ type: 'ready', launcher: { title: 'Codefox' } }), { type: 'ready' });
  assert.deepEqual(parseFrameMessage({ type: 'close' }), { type: 'close' });
  const token = 'a'.repeat(32);
  assert.deepEqual(parseFrameMessage({ type: 'session', token, expiresAt: '2030-01-01T00:00:00Z' }), { type: 'session', token, expiresAt: '2030-01-01T00:00:00Z' });
  assert.deepEqual(parseFrameMessage({ type: 'session', token: 'short' }), { type: 'session' });
  assert.deepEqual(parseFrameMessage({ type: 'session', token: `${'a'.repeat(30)}<script>` }), { type: 'session' });
  for (const bad of [null, 'ready', 7, { type: 'unread', count: 2 }, { type: 'ask', text: 'x' }, {}]) assert.equal(parseFrameMessage(bad), null, JSON.stringify(bad));
});

test('the visitor session is kept where embed.js keeps it, dropped when stale, rejected or unreadable', () => {
  const store = memoryStore();
  const token = 'b'.repeat(40);
  assert.equal(agentStorageKey(CODEFOX_AGENT), 'culpeo:https://agent.codefox.ai:general');
  assert.equal(readAgentToken(store, CODEFOX_AGENT), null);
  writeAgentToken(store, CODEFOX_AGENT, { token, expiresAt: '2030-01-01T00:00:00Z' });
  assert.equal(readAgentToken(store, CODEFOX_AGENT, Date.parse('2029-12-31T00:00:00Z')), token);
  assert.equal(readAgentToken(store, CODEFOX_AGENT, Date.parse('2030-01-02T00:00:00Z')), null);
  assert.equal(store.map.size, 0, 'a stale session is forgotten');
  writeAgentToken(store, CODEFOX_AGENT, { token });
  assert.equal(readAgentToken(store, CODEFOX_AGENT), token);
  writeAgentToken(store, CODEFOX_AGENT, {});
  assert.equal(readAgentToken(store, CODEFOX_AGENT), null);
  store.set(agentStorageKey(CODEFOX_AGENT), '{not json');
  assert.equal(readAgentToken(store, CODEFOX_AGENT), null);
});

test('the palette reopens on the agent only when it was closed there', () => {
  assert.equal(recallAsking(), false);
  rememberAsking(true);
  assert.equal(recallAsking(), true);
  rememberAsking(false);
  assert.equal(recallAsking(), false);
});

const reply = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A stream of these bytes, cut wherever the network likes: here, mid-line. */
const streamed = (text, cut = 7) => async () => {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += cut) controller.enqueue(bytes.slice(i, i + cut));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
};
const query = async (fetchImpl, signal) => {
  const events = [];
  const answer = await queryEverything('https://a.example', 'acme', (e) => events.push(e), signal, fetchImpl);
  return { answer, events };
};

test('every op posts JSON with the cookie to Admin /api/palette', async () => {
  let seen;
  const spy = async (url, init) => { seen = { url, init }; return new Response('{"type":"done","failed":[]}\n', { status: 200 }); };
  await queryEverything('https://admin.example.com/', 'acme', () => {}, undefined, spy);
  assert.equal(seen.url, 'https://admin.example.com/api/palette');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.credentials, 'include');
  assert.equal(seen.init.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(seen.init.body), { op: 'query', q: 'acme' });
  await queryEverything('https://admin.example.com', 'x'.repeat(300), () => {}, undefined, spy);
  assert.equal(JSON.parse(seen.init.body).q.length, 200);
  await runAction('https://admin.example.com', 'fennec_get_deal', { id: 1 }, false, undefined, spy);
  assert.deepEqual(JSON.parse(seen.init.body), { op: 'run', tool: 'fennec_get_deal', arguments: { id: 1 } });
  await runAction('https://admin.example.com', 'fennec_update_deal', {}, true, undefined, spy);
  assert.equal(JSON.parse(seen.init.body).confirmed, true);
  assert.equal(paletteEndpoint(''), '/api/palette');
});

test('a query is heard event by event as the stream arrives, however the bytes are cut', async () => {
  const lines = [
    { type: 'actions', actions: [{ tool: 'fennec_create_deal', app: 'fennec', appName: 'Fennec', title: 'Create deal', summary: 's', effect: 'write', inputSchema: { type: 'object' } }] },
    { type: 'app', result: { app: 'fennec', appName: 'Fennec', rows: [{ label: 'Acme', hint: 'Deal', href: 'https://f.example/d/1' }] } },
    { type: 'app', result: { app: 'arctic', appName: 'Arctic', rows: [{ label: 'Acme sync', href: 'https://m.example/m/1' }] } },
    { type: 'done', failed: ['Corsac'] },
  ].map((l) => JSON.stringify(l)).join('\n');
  const { answer, events } = await query(streamed(lines));
  assert.deepEqual(events.map((e) => e.type), ['actions', 'app', 'app', 'done']);
  // A tool's description is written for a model: what an older Admin still sends as `summary` never reaches a person.
  assert.equal('summary' in events[0].actions[0], false);
  assert.equal(events[1].group.rows[0].href, 'https://f.example/d/1');
  assert.deepEqual(answer, { ok: true, data: { failed: ['Corsac'] } });
});

test('answers are parsed defensively: malformed rows, unsafe links and unknown lines are dropped', async () => {
  const app = parseQueryEvent(JSON.stringify({ type: 'app', result: { app: 'fennec', appName: 'Fennec', rows: [{ label: 'Acme', hint: 'Deal', href: 'https://f.example/d/1' }, { label: 'Bad', href: 'javascript:alert(1)' }, { href: 'https://f.example/x' }, 7] } }));
  assert.deepEqual(app.group.rows, [{ label: 'Acme', hint: 'Deal', href: 'https://f.example/d/1' }]);
  assert.equal(parseQueryEvent(JSON.stringify({ type: 'app', result: { appName: 'no app id' } })), null);
  assert.equal(parseQueryEvent('not json'), null);
  assert.equal(parseQueryEvent(JSON.stringify({ type: 'surprise' })), null);
  assert.equal(parseQueryEvent(JSON.stringify({ type: 'actions', actions: [{ title: 'no tool' }] })).actions.length, 0);
  assert.deepEqual(parseQueryEvent(JSON.stringify({ type: 'done', failed: ['Corsac', 3] })), { type: 'done', failed: ['Corsac'] });
  assert.deepEqual((await runAction('https://a.example', 't', {}, false, undefined, reply(200, { needsConfirm: true, tool: 't', effect: 'write', summary: 'Changes x' }))).data, { kind: 'needsConfirm', tool: 't', effect: 'write' });
  assert.deepEqual((await runAction('https://a.example', 't', {}, false, undefined, reply(200, { ok: true, text: 'done', isError: true }))).data, { kind: 'done', text: 'done', isError: true });
  assert.equal((await runAction('https://a.example', 't', {}, false, undefined, reply(200, { nope: 1 }))).error.kind, 'failed');
});

test('failures are one kind each and never throw', async () => {
  const signedOut = await query(reply(401, { error: 'signed_out', message: 'no', signIn: 'https://admin.example.com/signin?next=/connections' }));
  assert.deepEqual(signedOut.answer, { ok: false, error: { kind: 'signed_out', message: 'no', signIn: 'https://admin.example.com/signin?next=/connections' } });
  // An unsafe or missing sign-in address falls back to Admin's own.
  assert.equal((await paletteCall('https://admin.example.com', {}, undefined, reply(401, { error: 'signed_out', signIn: 'javascript:alert(1)' }))).error.signIn, 'https://admin.example.com/signin?next=/connections');
  for (const [status, error, kind] of [[403, 'no_app_access', 'no_app_access'], [429, 'rate_limited', 'rate_limited'], [503, 'unavailable', 'unavailable'], [500, 'boom', 'failed'], [503, undefined, 'unavailable']]) {
    assert.equal((await query(reply(status, error ? { error, message: 'm' } : {}))).answer.error.kind, kind);
  }
  assert.equal((await query(async () => new Response('<html>', { status: 502 }))).answer.error.kind, 'failed');
  assert.equal((await query(async () => { throw new TypeError('Failed to fetch'); })).answer.error.kind, 'network');
  const controller = new AbortController();
  controller.abort();
  assert.equal((await query(async () => { throw new DOMException('x', 'AbortError'); }, controller.signal)).answer.error.kind, 'aborted');
});

test('only a read runs without a click: anything else is treated as a write', () => {
  assert.equal(isWriteEffect('read'), false);
  assert.equal(isWriteEffect('read, external'), false);
  assert.equal(isWriteEffect('write'), true);
  assert.equal(isWriteEffect('destructive'), true);
  assert.equal(isWriteEffect('write, external'), true);
  assert.equal(isWriteEffect(''), true);
});

test('the new words exist, and the new files carry no em dash, no hex and no HTML injection', () => {
  for (const key of ['inEveryApp', 'actionsGroup', 'signInRow', 'askGroup', 'askRow', 'askConnecting', 'askUnavailable', 'askOpenPage', 'formConfirm', 'footerAsk']) assert.ok(PALETTE_MESSAGES[key], key);
  assert.equal(PALETTE_MESSAGES.askRow('who?'), 'Ask Codefox: who?');
  assert.equal(PALETTE_MESSAGES.signInRow, 'Sign in to Codefox to search every app');
  for (const file of ['../react/palette-text.ts', '../react/palette-form.ts', '../react/palette-ask.ts', '../react/palette-codefox.ts', '../react/PaletteSmart.tsx', '../react/PaletteAsk.tsx', '../react/messages/palette.ts', '../css/palette.css']) {
    const src = read(file);
    // palette.css has older prose with dashes; this feature's block is the part between its two headings.
    const mine = file.endsWith('palette.css') ? src.slice(src.indexOf('smart ⌘K:'), src.indexOf('the visible way in')) : src;
    assert.ok(mine.length > 100 && !mine.includes('\u2014'), `${file} has an em dash`);
    if (file.endsWith('.css')) assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), `${file} has a hex`);
    assert.ok(!/dangerouslySetInnerHTML|innerHTML/.test(src), `${file} writes HTML`);
  }
  // The palette reaches Admin from the browser with the cookie, through the one client.
  assert.match(read('../react/palette-codefox.ts'), /credentials: "include"/);
  assert.ok(!/fetch\(/.test(read('../react/PaletteSmart.tsx')), 'PaletteSmart calls Admin only through palette-codefox');
  // Ask Codefox talks to the agent's frame only, never to Admin or a product's server, and only with the agent's exact origin.
  const ask = read('../react/PaletteAsk.tsx');
  assert.ok(!/fetch\(/.test(ask), 'PaletteAsk fetches nothing');
  assert.match(ask, /postMessage\(message, origin\)/);
  assert.match(ask, /event\.origin !== origin/);
});

test('Ask Codefox opens no agent unless Admin names one (nothing a person types leaves by default)', async () => {
  const warmWith = (body) => warmPalette('https://admin.test', async () => new Response(JSON.stringify(body), { status: 200 }));
  assert.equal(await warmWith({ ok: true, tools: 3, ask: null }), null);
  assert.equal(await warmWith({ ok: true, tools: 3 }), null);
  assert.deepEqual(await warmWith({ ok: true, tools: 3, ask: { origin: 'https://agent.codefox.ai', inbox: 'general' } }), { origin: 'https://agent.codefox.ai', inbox: 'general' });
  assert.equal(await warmPalette('https://admin.test', async () => { throw new Error('offline'); }), null);
  assert.equal(parseAskAgent({ origin: 'http://agent.example', inbox: 'general' }), null);
  assert.equal(parseAskAgent({ origin: 'https://agent.example/path', inbox: 'general' }), null);
  assert.equal(parseAskAgent({ origin: 'https://agent.example', inbox: '../x' }), null);
  // The palette itself never falls back to Codefox's own agent.
  assert.doesNotMatch(read('../react/CommandPalette.tsx'), /CODEFOX_AGENT/);
});
