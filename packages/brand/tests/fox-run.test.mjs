// packages/brand/tests/fox-run.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHECK_POINTS, FOX_BOX, FOX_CODE, GRAVITY, JUMP_SPEED, KONAMI, MAX_SPEED, MERCY, PHASES,
  foxBox, gapAfter, hearKey, phaseAt, pressJump, readBest, runStart, runStep, saveBest, secretLabel,
} from '../react/fox-run.ts';

/**
 * react/fox-run.ts is the fox's hidden run. The promise that matters most is
 * fairness: every pattern the spawner can make is clearable at every speed,
 * which the bot below proves over whole runs. The rest pins the rules a
 * player learns by feel: a tap hops and a hold leaps, ducking clears the
 * page, checks build a streak and a miss breaks it, the Probe takes one hit.
 */

const memory = (seed = {}) => {
  const map = new Map(Object.entries(seed));
  return { get: (k) => map.get(k) ?? null, set: (k, v) => (map.set(k, v), true), remove: (k) => map.delete(k) };
};

const type = (keys) => keys.reduce((s, key) => (s.open ? s : hearKey(s.heard, key)), { heard: [], open: false });

const HAZARDS = new Set(['bug', 'swarm', 'lock', 'page']);

/** Plays like a person who has got the hang of it: ducks the page, and jumps
 *  everything else so the apex lands over it, holding until it has passed.
 *  `lead` is how far ahead it jumps, as seconds of travel. */
const bot = (state) => player(state, 0.3);
function player(state, lead) {
  const me = foxBox(state.fox);
  const next = state.things
    .filter((t) => !t.done && HAZARDS.has(t.kind) && t.x + t.w > me.l)
    .sort((a, b) => a.x - b.x)[0];
  if (!next) return { jump: false, duck: false };
  const d = next.x - me.r;
  if (next.kind === 'page') return { jump: false, duck: d < state.speed * 0.2 };
  return { jump: d < state.speed * lead - 20, duck: false };
}

function play(seed, seconds, input = bot) {
  const state = runStart(seed);
  for (let t = 0; t < seconds && state.mode === 'running'; t += 1 / 60) runStep(state, input(state), 1 / 60);
  return state;
}

const keys = (text) => [...text];

test('"fox" opens it, in any case and with or without spaces', () => {
  for (const text of ['fox', 'FOX', 'Fox', 'fOx', 'f o x', 'play fox', 'PlayFox', 'play  FOX'])
    assert.equal(type(keys(text)).open, true, JSON.stringify(text));
  assert.equal(secretLabel(), FOX_CODE.join(''));
});

test('only the code opens it', () => {
  for (const text of ['fo', 'fax', 'f x', 'xof', 'foks', 'fo-x'])
    assert.equal(type(keys(text)).open, false, JSON.stringify(text));
  assert.equal(type(['f', 'o', 'Enter', 'x']).open, false, 'a key between breaks it');
});

test('the Konami code still works, for whoever tries it', () => {
  assert.equal(type(KONAMI).open, true);
  assert.equal(type(KONAMI.slice(0, -1)).open, false);
  assert.equal(type(['ArrowUp', ...KONAMI]).open, true, 'an extra ↑ first still counts');
  assert.equal(type([...KONAMI.slice(0, 4), 'x', ...KONAMI.slice(4)]).open, false, 'a stray key breaks it');
});

test('what is heard stays short, and opening starts it over', () => {
  let heard = [];
  for (const key of keys('the quick brown fax jumps over')) heard = hearKey(heard, key).heard;
  assert.ok(heard.length <= KONAMI.length);
  assert.deepEqual(hearKey(['f', 'o'], 'x'), { heard: [], open: true });
});

test('a fox that never jumps is caught by the first bug', () => {
  const state = play(1, 10, () => ({ jump: false, duck: false }));
  assert.equal(state.mode, 'over');
  assert.equal(state.cause, 'bug', 'phase one throws nothing but bugs');
  assert.ok(state.time > 1, 'with a clear run-up first');
});

test('fair: a player with the hang of it survives every seed to top speed', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const state = play(seed, 120);
    assert.equal(state.mode, 'running', `seed ${seed} ended at ${state.time.toFixed(1)}s on a ${state.cause}`);
    assert.equal(state.speed, MAX_SPEED);
    assert.equal(state.phase, PHASES.length - 1);
  }
});

test('and not a walkover: jump much too early and the landing is on the bug', () => {
  for (let seed = 1; seed <= 10; seed++) {
    const state = play(seed, 120, (s) => player(s, 0.6));
    assert.equal(state.mode, 'over', `seed ${seed}`);
  }
});

test('the same seed is the same run', () => {
  assert.equal(play(7, 60).score, play(7, 60).score);
  assert.notEqual(play(7, 60).score, play(8, 60).score);
});

test('the gap after a hazard always leaves room to land and take off again', () => {
  const air = JUMP_SPEED / GRAVITY + Math.sqrt((JUMP_SPEED ** 2 / GRAVITY) / (GRAVITY * 1.7));
  for (const speed of [380, 600, MAX_SPEED]) {
    for (let phase = 0; phase < PHASES.length; phase++) {
      assert.ok(gapAfter(speed, phase, 0) > speed * air + (FOX_BOX.right - FOX_BOX.left), `${speed} px/s, phase ${phase}`);
    }
  }
});

test('a tap hops and a hold leaps', () => {
  const apex = (holdFor) => {
    const state = runStart(1);
    let top = 0;
    for (let t = 0; t < 0.8; t += 1 / 120) {
      runStep(state, { jump: t < holdFor, duck: false }, 1 / 120);
      top = Math.max(top, state.fox.y);
    }
    return top;
  };
  const hop = apex(1 / 120);
  const leap = apex(1);
  assert.ok(hop > 13, `a hop still clears a bug (${hop.toFixed(1)}px)`);
  assert.ok(leap > hop * 2.5, `hop ${hop.toFixed(1)}px, leap ${leap.toFixed(1)}px`);
});

test('a jump pressed just before landing happens on landing', () => {
  const state = runStart(1);
  runStep(state, { jump: true, duck: false }, 1 / 60);
  while (state.fox.y > 3) runStep(state, { jump: false, duck: false }, 1 / 240);
  runStep(state, { jump: true, duck: false }, 1 / 240);
  for (let i = 0; i < 12 && state.fox.y > 0; i++) runStep(state, { jump: true, duck: false }, 1 / 240);
  runStep(state, { jump: true, duck: false }, 1 / 60);
  assert.ok(state.fox.vy > 0, 'it went straight back up');
});

test('a tap shorter than a frame still jumps', () => {
  // Pressed and let go between two frames: the step never sees it held.
  const state = runStart(1);
  runStep(state, { jump: false, duck: false }, 1 / 60);
  pressJump(state);
  runStep(state, { jump: false, duck: false }, 1 / 60);
  assert.equal(state.fox.grounded, false, 'it left the ground');
  assert.ok(state.fox.vy <= 420, 'as a hop: the key was already up');
});

test('a duck still held from the ground does not cut the jump short', () => {
  const apex = (duckFor) => {
    const state = runStart(1);
    runStep(state, { jump: false, duck: true }, 0.1);
    let top = 0;
    for (let t = 0; t < 0.8; t += 1 / 240) {
      runStep(state, { jump: true, duck: t < duckFor }, 1 / 240);
      top = Math.max(top, state.fox.y);
    }
    return top;
  };
  const clean = apex(0);
  for (const lingers of [0.05, 0.3, 1]) assert.ok(apex(lingers) > clean - 1, `down let go ${lingers}s late: ${apex(lingers).toFixed(1)}px of ${clean.toFixed(1)}px`);
});

test('a duck pressed in the air dives', () => {
  const landing = (diveAt) => {
    const state = runStart(1);
    let t = 0;
    for (; t < 1.5; t += 1 / 240) {
      runStep(state, { jump: t < 0.2, duck: diveAt !== null && t >= diveAt }, 1 / 240);
      if (t > 0.05 && state.fox.grounded) break;
    }
    return t;
  };
  assert.ok(landing(0.25) < landing(null) - 0.08, `dived ${landing(0.25).toFixed(2)}s, floated ${landing(null).toFixed(2)}s`);
});

/** A run with one thing placed right in front of the fox. */
function facing(kind, extra = {}) {
  const state = { ...runStart(1), gap: 1e9, ...extra };
  const sizes = { bug: [20, 13, 0], page: [26, 16, 27], check: [18, 18, 14] };
  const [w, h, y] = sizes[kind];
  state.things.push({ kind, x: FOX_BOX.right + 4, y, w, h, done: false });
  return state;
}

test('the page flies over a ducked fox and into a standing one', () => {
  const ducked = facing('page');
  runStep(ducked, { jump: false, duck: true }, 0.4);
  assert.equal(ducked.mode, 'running');
  const standing = facing('page');
  runStep(standing, { jump: false, duck: false }, 0.4);
  assert.equal(standing.mode, 'over');
  assert.equal(standing.cause, 'page');
});

test('checks build a streak that multiplies, and a missed one breaks it', () => {
  const state = { ...runStart(1), gap: 1e9 };
  for (let i = 0; i < 3; i++) state.things.push({ kind: 'check', x: FOX_BOX.right + 4 + i * 34, y: 14, w: 18, h: 18, done: false });
  runStep(state, { jump: false, duck: false }, 0.6);
  assert.equal(state.streak, 3);
  assert.equal(state.bonus, CHECK_POINTS * (1 + 2 + 3));
  state.things.push({ kind: 'check', x: FOX_BOX.right + 4, y: 58, w: 18, h: 18, done: false });
  runStep(state, { jump: false, duck: false }, 0.4);
  assert.equal(state.streak, 0, 'one out of reach overhead');
  assert.equal(state.bonus, CHECK_POINTS * 6, 'a miss costs the streak, never points already won');
});

test('the Probe takes one hit, then a moment of mercy, then no more', () => {
  const state = facing('bug', { shield: true });
  runStep(state, { jump: false, duck: false }, 0.2);
  assert.equal(state.mode, 'running');
  assert.equal(state.shield, false);
  assert.ok(state.events.includes('shield'));
  state.things.push({ kind: 'bug', x: FOX_BOX.right - 10, y: 0, w: 20, h: 13, done: false });
  runStep(state, { jump: false, duck: false }, MERCY / 2);
  assert.equal(state.mode, 'running', 'still inside the mercy window');
  runStep(state, { jump: false, duck: false }, MERCY);
  state.things.push({ kind: 'bug', x: FOX_BOX.right - 10, y: 0, w: 20, h: 13, done: false });
  runStep(state, { jump: false, duck: false }, 0.1);
  assert.equal(state.mode, 'over');
});

test('the phases are Protocol in order, reached by score', () => {
  assert.equal(PHASES.length, 6);
  assert.equal(PHASES[0].name, 'Intake & Context Lock');
  assert.equal(PHASES[4].name, 'Launch & Ops Readiness');
  assert.equal(phaseAt(0), 0);
  assert.equal(phaseAt(PHASES[1].at - 1), 0);
  assert.equal(phaseAt(PHASES[1].at), 1);
  assert.equal(phaseAt(99999), PHASES.length - 1);
  const state = { ...runStart(1), gap: 1e9, distance: PHASES[1].at * 10 - 1 };
  runStep(state, { jump: false, duck: false }, 1 / 60);
  assert.equal(state.phase, 1);
  assert.deepEqual(state.events, ['phase']);
});

test('the best is only ever raised, announced once, and garbage reads as none', () => {
  const store = memory();
  assert.equal(readBest(store), 0);
  assert.equal(saveBest(store, 420.7), 420);
  assert.equal(saveBest(store, 100), 420);
  assert.equal(readBest(memory({ 'fx-fox:run-best': 'banana' })), 0);
  assert.equal(readBest(memory({ 'fx-fox:run-best': '-5' })), 0);

  const state = { ...runStart(1, 10), gap: 1e9 };
  const heard = [];
  for (let i = 0; i < 120; i++) {
    runStep(state, { jump: false, duck: false }, 1 / 60);
    heard.push(...state.events);
  }
  assert.equal(heard.filter((e) => e === 'best').length, 1);
  assert.equal(state.beaten, true);
  const first = { ...runStart(1, 0), gap: 1e9 };
  runStep(first, { jump: false, duck: false }, 2);
  assert.equal(first.beaten, false, 'a first run has nothing to beat');
});

test('the run draws the real fox: every path FoxRun.tsx paints is one of Fox.tsx\'s', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const run = readFileSync(join(root, 'react/FoxRun.tsx'), 'utf8');
  const fox = readFileSync(join(root, 'react/Fox.tsx'), 'utf8');
  const parts = [...run.matchAll(/\{ fill: "(#[0-9A-F]{6})", d: "([^"]+)" \}/g)];
  assert.equal(parts.length, 9, 'four tail facets and five body facets');
  for (const [, fill, d] of parts) assert.ok(fox.includes(`fill="${fill}" d="${d}"`), `Fox.tsx no longer draws ${fill} ${d}`);
});

test('the run is mounted once, in SuiteKeys, and nowhere offers it', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const palette = readFileSync(join(root, 'react/CommandPalette.tsx'), 'utf8');
  assert.equal(palette.match(/<FoxRun \/>/g)?.length, 1);
  assert.doesNotMatch(palette, /run:\s*\(\)\s*=>.*FoxRun|fox run/i, 'not a palette command');
  assert.doesNotMatch(readFileSync(join(root, 'react/shortcuts.ts'), 'utf8'), /ArrowUp|↑↑/, 'not on the shortcut sheet');
});
