// packages/brand/tests/suite-theme.test.mjs
//
// Theme follows the person across the suite (react/suite-theme.ts): one cookie on the parent domain that every
// product reads before its own stored choice and writes only when a person chooses.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { SUITE_THEME_COOKIE, readSuiteThemeFrom, suiteCookieDomain, suiteThemeCookie } = await import('../react/suite-theme.ts');
const { createTheme } = await import('../react/theme.ts');
const { themePrePaintScript } = await import('../react/theme-script.ts');

// A page with a cookie jar, a host, local storage and a tab that can be hidden and shown.
function page({ host = 'crm.example.com', cookie = '', stored = null, osDark = false } = {}) {
  const classes = new Set(), store = new Map(), docListeners = new Map(), jar = new Map();
  for (const part of cookie.split(';').map(s => s.trim()).filter(Boolean)) { const [k, ...v] = part.split('='); jar.set(k, v.join('=')); }
  if (stored) store.set('t', stored);
  const written = [];
  globalThis.document = {
    documentElement: { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) }, setAttribute() {}, removeAttribute() {} },
    head: { appendChild() {} }, body: {}, createElement: () => ({ remove() {} }), visibilityState: 'visible',
    addEventListener: (name, fn) => docListeners.set(name, fn), removeEventListener: name => docListeners.delete(name),
    get cookie() { return [...jar].map(([k, v]) => `${k}=${v}`).join('; '); },
    set cookie(text) { written.push(text); const [pair] = text.split(';'); const [k, ...v] = pair.split('='); jar.set(k.trim(), v.join('=')); },
  };
  globalThis.location = { hostname: host, protocol: 'https:' };
  globalThis.window = {
    matchMedia: () => ({ matches: osDark, addEventListener() {}, removeEventListener() {} }), getComputedStyle: () => ({ opacity: '1' }),
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
  };
  globalThis.localStorage = globalThis.window.localStorage;
  return { classes, store, jar, written, comeBack: () => docListeners.get('visibilitychange')?.() };
}
const make = (extra = {}) => createTheme({ key: 't', event: 't:change', classes: { dark: 'dark', light: 'light' }, ...extra });

test('the parent domain is what products share, and there is none on a bare host', () => {
  assert.equal(suiteCookieDomain('crm.example.com'), 'example.com');
  assert.equal(suiteCookieDomain('Admin.Example.COM.'), 'example.com');
  assert.equal(suiteCookieDomain('crm.acme-ab12.hosted.codefox.ai'), 'acme-ab12.hosted.codefox.ai');
  for (const host of ['localhost', 'crm.localhost', '127.0.0.1', '192.168.1.20', '[::1]', 'intranet', 'example.com', '']) {
    assert.equal(suiteCookieDomain(host), null, host);
  }
});

test('the cookie is one of three words or it is ignored (attack: another host under the domain writes something else)', () => {
  assert.equal(readSuiteThemeFrom(`a=1; ${SUITE_THEME_COOKIE}=dark; b=2`), 'dark');
  for (const value of ['Dark', 'dark%0d%0a', 'night', '<script>', '', 'dark;x', '"dark"']) {
    assert.equal(readSuiteThemeFrom(`${SUITE_THEME_COOKIE}=${value}`), value === 'dark;x' ? 'dark' : null, value);
  }
  assert.equal(readSuiteThemeFrom('other-fx-theme=dark'), null);
  assert.equal(readSuiteThemeFrom(''), null);
});

test('what is written: the parent domain, the whole site, a year, Lax, Secure on https', () => {
  assert.equal(suiteThemeCookie('dark', 'crm.example.com', true), 'fx-theme=dark; Domain=example.com; Path=/; Max-Age=31536000; SameSite=Lax; Secure');
  assert.equal(suiteThemeCookie('light', 'crm.example.com', false), 'fx-theme=light; Domain=example.com; Path=/; Max-Age=31536000; SameSite=Lax');
  assert.equal(suiteThemeCookie('dark', 'localhost', false), null);
});

test('a choice made in another product wins over what this one stored', () => {
  const p = page({ cookie: 'fx-theme=dark', stored: 'light' });
  const theme = make();
  assert.equal(theme.getPref(), 'dark');
  theme.apply(theme.getPref());
  assert.ok(p.classes.has('dark'));
});

test('with no choice in the suite yet, the product keeps its own, and nothing is written until a person chooses', () => {
  const p = page({ stored: 'light' });
  const theme = make();
  assert.equal(theme.getPref(), 'light');
  theme.apply(theme.getPref());
  assert.deepEqual(p.written, []);
  theme.setPref('dark');
  assert.deepEqual(p.written, ['fx-theme=dark; Domain=example.com; Path=/; Max-Age=31536000; SameSite=Lax; Secure']);
  assert.equal(p.store.get('t'), 'dark');
});

test('coming back to a tab picks up a choice made elsewhere, and repaints only on a real change', () => {
  const p = page({ stored: 'light' });
  const theme = make();
  const heard = [];
  const off = theme.subscribe(pref => heard.push(pref));
  p.comeBack();
  assert.deepEqual(heard, []);
  p.jar.set('fx-theme', 'dark');
  p.comeBack();
  p.comeBack();
  assert.deepEqual(heard, ['dark']);
  assert.ok(p.classes.has('dark'));
  off();
});

test('on localhost, or with shared off, a product reads and writes only its own choice', () => {
  const local = page({ host: 'localhost', stored: 'light' });
  make().setPref('dark');
  assert.deepEqual(local.written, []);
  const off = page({ cookie: 'fx-theme=dark', stored: 'light' });
  const theme = make({ shared: false });
  assert.equal(theme.getPref(), 'light');
  theme.setPref('system');
  assert.deepEqual(off.written, []);
});

test('the pre-paint script reads the same cookie first, so the first paint agrees with the hook', () => {
  const run = (cookie, stored, config = {}) => {
    const p = page({ cookie, stored });
    new Function(themePrePaintScript({ key: 't', event: 'e', classes: { dark: 'dark', light: 'light' }, ...config }))();
    return p.classes.has('dark') ? 'dark' : 'light';
  };
  assert.equal(run('fx-theme=dark', 'light'), 'dark');
  assert.equal(run('', 'dark'), 'dark');
  assert.equal(run('fx-theme=light', 'dark'), 'light');
  assert.equal(run('fx-theme=night', 'dark'), 'dark');
  assert.equal(run('fx-theme=dark', 'light', { shared: false }), 'light');
});
