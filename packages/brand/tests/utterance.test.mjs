// packages/brand/tests/utterance.test.mjs
//
// An utterance's speaker line carries the product's marks and actions after the name (`aside`): Arctic draws where
// the words came from (captions or transcribed) and its copy, link and remove buttons there. Rendered on the server
// through the showroom's Vite, as tests/go-mode.test.mjs does.
//
// Run without a listening server or child test workers (npm test does):
// node --test --test-concurrency=1 packages/brand/tests/utterance.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer as httpServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../tools/den-showroom/', import.meta.url));
const require = createRequire(`${root}package.json`);
const { createElement: h } = require('react');
const { renderToStaticMarkup: render } = require('react-dom/server');
const { createServer } = await import(require.resolve('vite'));

test('aside: drawn after the name, and on a continued utterance without the name', async (t) => {
  const transport = httpServer();
  const server = await createServer({ root, configFile: `${root}vite.config.ts`, configLoader: 'runner', cacheDir: '/tmp/den-kit-utterance-vite-tests', optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, hmr: { server: transport }, watch: null }, appType: 'custom', logLevel: 'error' });
  t.after(() => server.close());
  const { Transcript, Utterance } = await server.ssrLoadModule('@brand/react/Transcript.tsx');
  const maya = { id: 'm', name: 'Maya Chen', hue: 'jade' };
  const html = render(h(Transcript, null,
    h(Utterance, { key: 1, at: 0, speaker: maya, aside: h('b', { className: 'mark' }, 'Captions') }, 'Thanks for joining.'),
    h(Utterance, { key: 2, at: 5, speaker: maya, aside: h('b', { className: 'mark' }, 'Transcribed') }, 'Two more things.'),
    h(Utterance, { key: 3, at: 9, speaker: maya }, 'And that is all.'),
  ));
  const items = html.split('<li').slice(1);
  assert.match(items[0], /fx-person-name[\s\S]*fx-utterance-aside"><b class="mark">Captions/, 'the aside follows the name');
  assert.doesNotMatch(items[1], /fx-person-name/, 'a continued utterance draws no name');
  assert.match(items[1], /fx-utterance-speaker"><div class="fx-utterance-aside"><b class="mark">Transcribed/, 'but keeps its aside');
  assert.doesNotMatch(items[2], /fx-utterance-speaker/, 'a continued utterance with no aside draws no speaker line');
});

test('aside: the class it writes is defined in the kit', () => {
  const css = readFileSync(new URL('../css/kit/timeline.css', import.meta.url), 'utf8');
  assert.match(css, /\.fx-utterance-aside \{/);
});
