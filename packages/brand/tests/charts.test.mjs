import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { niceTicks, linearScale, partsShape } from '../react/chart-geometry.ts';

test('nice ticks include zero, cover the maximum and stay finite for empty and fractional data', () => {
  assert.deepEqual(niceTicks(12), [0, 5, 10, 15]);
  assert.deepEqual(niceTicks(0), [0, 1]);
  assert.deepEqual(niceTicks(0.3), [0, 0.1, 0.2, 0.3]);
  // Counts: two conversations is 0, 1, 2, never 0, 0.5, 1, 1.5, 2.
  assert.deepEqual(niceTicks(2), [0, 0.5, 1, 1.5, 2]);
  assert.deepEqual(niceTicks(2, 4, true), [0, 1, 2]);
  assert.deepEqual(niceTicks(10, 4, true), [0, 3, 6, 9, 12]);
  assert.deepEqual(niceTicks(12, 4, true), niceTicks(12));
  assert.equal(linearScale(10, 100)(5), 50);
  assert.equal(linearScale(0, 100)(0), 0);
  assert.equal(linearScale(10, 100)(-1), 0);
});

test('parts distribute rounding without inventing a share for an empty part', () => {
  assert.deepEqual(partsShape([1, 1, 1]).map(p => p.percent), [34, 33, 33]);
  for (let length = 1; length < 80; length++) {
    const parts = partsShape(Array.from({ length }, (_, i) => i + 1));
    assert.equal(parts.reduce((sum, p) => sum + p.percent, 0), 100);
    assert.ok(Math.abs(parts.reduce((sum, p) => sum + p.fraction, 0) - 1) < 1e-10);
  }
  assert.deepEqual(partsShape([0, 0]).map(p => p.percent), [0, 0]);
  assert.equal(partsShape([0, 1000])[0].fraction, 0);
});

test('a chart frame takes its width from its parent, never from the plot it has not measured yet', () => {
  // Before ChartFrame measures, the plot is defaultWidth (600) wide. Without containment a grid or flex track sized
  // from its content grew to it, the frame measured the grown track, and Culpeo's People scrolled sideways on a phone.
  const css = readFileSync(new URL('../css/kit/charts.css', import.meta.url), 'utf8');
  const frame = css.match(/\.fx-chart-frame \{([^}]*)\}/)?.[1] ?? '';
  assert.match(frame, /contain: inline-size/);
  assert.match(frame, /overflow-x: auto/);
});

// Rendering uses the showroom's React/TypeScript installation when present.
// The brand package's dependency-free geometry gate also runs on its own in CI.
const { createRequire } = await import('node:module');
const { dirname, resolve } = await import('node:path');
const { fileURLToPath } = await import('node:url');
const showroomRequire = createRequire(new URL('../../../tools/den-showroom/package.json', import.meta.url));
let renderer;
try {
  const ts = showroomRequire('typescript');
  const React = showroomRequire('react');
  const { renderToStaticMarkup } = showroomRequire('react-dom/server');
  const cache = new Map();
  const load = path => {
    if (cache.has(path)) return cache.get(path).exports;
    const module = { exports: {} };
    cache.set(path, module);
    const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const requireLocal = name => {
      if (name === 'next/link') return { default: ({ children, ...props }) => React.createElement('a', props, children) };
      if (!name.startsWith('.')) return showroomRequire(name);
      const stem = resolve(dirname(path), name);
      const target = [stem, `${stem}.tsx`, `${stem}.ts`].find(file => { try { return readFileSync(file).length >= 0; } catch { return false; } });
      if (!target) throw new Error(`Cannot resolve ${name} from ${path}`);
      return load(target);
    };
    new Function('require', 'module', 'exports', code)(requireLocal, module, module.exports);
    return module.exports;
  };
  renderer = { h: React.createElement, render: renderToStaticMarkup, load };
} catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
}

test('every chart server-renders a named image and the same readings in a data table', { skip: !renderer && 'Install the showroom for the rendering gate' }, () => {
  const { h, render, load } = renderer;
  const Charts = load(fileURLToPath(new URL('../react/Charts.tsx', import.meta.url)));
  const fixtures = [
    ['Sparkline', { values: [0, 7] }], ['HBars', { rows: [{ label: 'Support', value: 7, back: 3 }] }],
    ['Funnel', { steps: [{ label: 'Reached', value: 14 }, { label: 'Replied', value: 7 }] }],
    ['PartsBar', { parts: [{ label: 'Email', value: 7 }] }], ['Donut', { parts: [{ label: 'Email', value: 7 }] }],
    ['BarChart', { series: [{ label: 'Responses', values: [0, 7] }], categories: ['Monday', 'Tuesday'], average: true }],
    ['LineChart', { series: [{ label: 'Responses', values: [0, 7] }], x: [1, 3], now: 2 }],
    ['AreaChart', { series: [{ label: 'Responses', values: [0, 7] }], x: ['Monday', 'Tuesday'] }],
    ['Gauge', { value: 7, max: 10 }], ['HeatGrid', { rows: [{ label: 'Support', values: [7] }], columns: ['Monday'] }],
  ];
  for (const [name, props] of fixtures) {
    const html = render(h(Charts[name], { ...props, label: `${name} readings`, id: `chart-${name}`, className: 'custom', 'data-owner': 'fixture' }));
    assert.match(html, /role="img"[^>]*aria-label="[^"]+"/, name);
    assert.match(html, /<caption>[^<]+readings<\/caption>/, name);
    assert.match(html, /<td>7<\/td>/, name);
    assert.match(html, /data-owner="fixture"/, name);
    assert.match(html, /class="fx-chart custom"/, name);
    assert.doesNotMatch(html, /(?:NaN|Infinity)/, name);
    if (name !== 'Sparkline') assert.equal((html.match(/class="fx-chart-tip-layer"/g) ?? []).length, 1, `${name} has one keyboard inspection stop`);
  }
  const crowded = render(h(Charts.LineChart, { label: 'Many series', x: ['Today'], series: Array.from({ length: 6 }, (_, i) => ({ label: `Inbox ${i}`, values: [i] })) }));
  assert.match(crowded, /More than five series/);
  assert.match(crowded, /<details[^>]*open=""/);
});

const geometry = await import('../react/chart-geometry.ts');

test('every sequential step chooses the higher AA text contrast in all seven products', () => {
  const products = JSON.parse(readFileSync(new URL('../tokens/products.json', import.meta.url), 'utf8')).filter(p => p.v9);
  assert.equal(products.length, 7);
  for (const product of products) for (const [i, fill] of product.v9.sequential.entries()) {
    const choice = geometry.textOn(fill, product.v9.ink);
    const ink = geometry.contrastRatio(fill, product.v9.ink);
    const white = geometry.contrastRatio(fill, '#ffffff');
    assert.equal(choice, ink > white ? 'ink' : 'white');
    assert.ok(Math.max(ink, white) >= 4.5, `${product.id} step ${i + 1}`);
    assert.equal(choice, i < 3 ? 'ink' : 'white', 'server fallback matches every canonical palette');
  }
});
