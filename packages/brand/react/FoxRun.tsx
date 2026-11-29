"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./Dialog";
import { FOX_HEAD_FACETS, foxGait, foxHead, foxLeg, foxPose, type FoxPose } from "./fox-motion";
import {
  CHECK_POINTS,
  FOX_X,
  GROUND,
  HEIGHT,
  MAX_STREAK,
  PHASES,
  WIDTH,
  hearKey,
  isNight,
  pressJump,
  readBest,
  runStart,
  runStep,
  saveBest,
  type Hazard,
  type RunEvent,
  type RunState,
  type Thing,
} from "./fox-run";
import { ignoresBareKey, KEY_GAP_MS } from "./keys";
import { useLocale } from "./locale";
import type { FoxMessages } from "./messages/fox";
import { safeLocal } from "./storage";
import { useKeydown } from "./use-keydown";

/**
 * The fox's hidden run (the rules are fox-run.ts). SuiteKeys mounts this once
 * per shell, so it is in every product that has a palette, and it costs one
 * keydown listener until somebody types the code. Nothing points at it: it
 * is not in the palette or on the shortcut sheet, and there are two hints,
 * each given once: the tag the fox shows when you find the last of its eight
 * tricks, and the palette's empty line the first time somebody searches it
 * for the code (fox-game.ts).
 *
 * The code is "fox" (fox-run.ts has the Konami code too). It is heard like
 * the palette's own bare keys: never while typing in a field, with Cmd, Ctrl
 * or Alt held, inside a menu, or under a modal. Case and spaces don't
 * matter, the keys have to come within KEY_GAP_MS of each other, and the
 * last one is swallowed so a page's own `x` never sees it.
 *
 * The run is a canvas inside the suite's Dialog, and the fox on it is the
 * real one: Fox.tsx's drawing, posed by the same fox-motion.ts math, so it
 * trots, backflips in and tumbles out exactly as it does everywhere else.
 * Everything else is drawn in the chassis' colours, read off the dialog, so
 * it wears each product's accent and follows a dark theme. Opened at night
 * (fox-run.ts' isNight), the scrolling code behind it is a night sky instead,
 * with Vulpecula, the little fox, drifting across it (drawSky). The frame loop
 * runs only while something moves, and the run pauses itself when the tab
 * hides or the window loses focus.
 */

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);
/** Most of the screen: ui.css caps it 16px short of each edge. */
const wide = { "--fx-dialog-w": "1400px" } as CSSProperties;

/** Mount once per shell to open the hidden fox runner when its keyboard code is entered. */
export function FoxRun() {
  const [open, setOpen] = useState(false);
  // Each open is a new run. The dialog keeps its content through the exit
  // transition, so reopening inside it would otherwise resume the old one.
  const [opens, setOpens] = useState(0);
  const heard = useRef<string[]>([]);
  const heardAt = useRef(0);
  const { fox: m, overlays } = useLocale().messages;

  useKeydown(
    (event) => {
      if (event.repeat || MODIFIERS.has(event.key)) return;
      if (ignoresBareKey(event)) {
        heard.current = [];
        return;
      }
      if (event.timeStamp - heardAt.current > KEY_GAP_MS) heard.current = [];
      heardAt.current = event.timeStamp;
      const next = hearKey(heard.current, event.key);
      heard.current = next.heard;
      if (!next.open) return;
      event.preventDefault();
      event.stopPropagation();
      setOpens((n) => n + 1);
      setOpen(true);
    },
    { capture: true },
  );

  return (
    <Dialog open={open} onClose={() => setOpen(false)}>
      <DialogContent size="xl" closeLabel={overlays.close} style={wide}>
        <DialogTitle>{m.title}</DialogTitle>
        <DialogDescription>{m.description}</DialogDescription>
        <Run key={opens} />
      </DialogContent>
    </Dialog>
  );
}

type Card =
  | { kind: "ready"; best: number }
  | { kind: "paused" }
  | { kind: "over"; cause: Hazard; score: number; best: number; beaten: boolean; phase: number };

const JUMP_KEYS = new Set([" ", "ArrowUp", "w", "W"]);
const DUCK_KEYS = new Set(["ArrowDown", "s", "S"]);
/** A held key does not restart a run the moment it ends. */
const RESTART_AFTER_MS = 450;

function Run() {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [said, setSaid] = useState("");
  const [focused, setFocused] = useState(false);
  // The loop below starts once per run and reads the words as they are now.
  const m = useLocale().messages.fox;
  const words = useRef(m);
  words.current = m;

  useEffect(() => {
    const surface = surfaceRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = WIDTH * dpr;
    canvas.height = HEIGHT * dpr;
    const colors = readColors(surface, ctx);
    // Decided once, as it opens: a run does not turn to night half way.
    const night = isNight(new Date());

    let mode: "ready" | "running" | "paused" | "over" = "ready";
    let state: RunState | null = null;
    let best = readBest(safeLocal);
    const input = { jump: false, duck: false };
    let frame = 0;
    let last = 0;
    const openedAt = performance.now();
    let overAt = 0;
    let fall = { y: 0, vy: 0 };
    let stride = 0;
    // 0 standing to 1 crouched, eased so the fox sinks rather than snaps.
    let crouch = 0;
    let landedAt = -1e9;
    let banner: { at: number; phase: number } | null = null;
    let bestAt = -1e9;
    let pops: { at: number; x: number; y: number; text: string; color: string }[] = [];
    let dust: { at: number; x: number; y: number; vx: number; vy: number }[] = [];
    let pointer: { id: number; y: number } | null = null;

    setCard({ kind: "ready", best });

    const react = (event: RunEvent, now: number) => {
      if (!state) return;
      const fox = state.fox;
      const head = { x: FOX_X + 56, y: GROUND - fox.y - 40 };
      if (event === "land") {
        landedAt = now;
        puff(now, 5);
      } else if (event === "jump") puff(now, 3);
      else if (event === "check") {
        // A trail of checks reads as one rising count, not a stack of tags.
        pops = pops.filter((p) => p.color !== colors.success);
        pops.push({ at: now, ...head, text: state.streak > 1 ? `+${CHECK_POINTS * state.streak}  ×${state.streak}` : `+${CHECK_POINTS}`, color: colors.success });
      }
      else if (event === "probe") pops.push({ at: now, ...head, text: words.current.probeOn, color: colors.accentInk });
      else if (event === "shield") pops.push({ at: now, ...head, text: words.current.caughtByProbe, color: colors.accentInk });
      else if (event === "phase") banner = { at: now, phase: state.phase };
      else if (event === "best") bestAt = now;
    };
    const puff = (now: number, n: number) => {
      if (reduced) return;
      for (let i = 0; i < n; i++)
        dust.push({ at: now, x: FOX_X + 30 + Math.random() * 24, y: GROUND - 1, vx: -60 - Math.random() * 90, vy: -20 - Math.random() * 40 });
    };

    const start = () => {
      state = runStart((Math.random() * 2 ** 31) | 0, best);
      mode = "running";
      stride = 0;
      banner = null;
      pops = [];
      dust = [];
      setCard(null);
      setSaid("");
      run();
    };
    const end = (now: number) => {
      if (!state || !state.cause) return;
      mode = "over";
      overAt = now;
      fall = { y: state.fox.y, vy: Math.min(0, state.fox.vy) };
      best = saveBest(safeLocal, state.score);
      setCard({ kind: "over", cause: state.cause, score: state.score, best, beaten: state.beaten, phase: state.phase });
      setSaid(words.current.runOver(words.current.causes[state.cause], state.score, best));
    };
    const pause = () => {
      input.jump = input.duck = false;
      if (mode !== "running") return;
      mode = "paused";
      setCard({ kind: "paused" });
    };
    const resume = () => {
      mode = "running";
      setCard(null);
      run();
    };
    // Space, ↑ or a tap: start, carry on, or jump.
    const go = (now: number) => {
      if (mode === "ready") start();
      else if (mode === "paused") resume();
      else if (mode === "over") {
        if (now - overAt > RESTART_AFTER_MS) start();
      } else if (state) {
        input.jump = true;
        pressJump(state);
      }
    };

    const moving = (now: number) =>
      mode === "running" ||
      (mode === "ready" && !reduced && now - openedAt < INTRO_MS) ||
      (mode === "over" && now - overAt < OUTRO_MS) ||
      pops.length > 0 ||
      dust.length > 0;

    const loop = (now: number) => {
      frame = 0;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      if (mode === "running" && state) {
        runStep(state, input, dt);
        for (const event of state.events) react(event, now);
        if (state.mode === "over") end(now);
        stride += dt * Math.PI * 2 * (5 + state.speed / 150) * (state.fox.grounded ? 1 : 0.25);
        crouch += ((state.fox.ducking ? 1 : 0) - crouch) * Math.min(1, dt / 0.05);
      }
      if (mode === "over" && fall.y > 0) {
        fall.vy -= 2400 * dt;
        fall.y = Math.max(0, fall.y + fall.vy * dt);
      }
      pops = pops.filter((p) => now - p.at < 800);
      dust = dust.filter((d) => now - d.at < 420);
      paint(now);
      if (moving(now)) frame = requestAnimationFrame(loop);
    };
    const run = () => {
      if (frame) return;
      last = 0;
      frame = requestAnimationFrame(loop);
    };

    const paint = (now: number) => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = colors.surface;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
      const distance = state?.distance ?? 0;
      // The sky holds still under reduced motion; the code never did.
      if (night) drawSky(ctx, colors, reduced ? 0 : distance);
      else drawCode(ctx, colors, distance);
      drawGround(ctx, colors, distance);
      for (const t of state?.things ?? []) drawThing(ctx, colors, t, now);
      for (const d of dust) {
        const s = (now - d.at) / 1000;
        ctx.globalAlpha = 0.5 * (1 - s / 0.42);
        ctx.fillStyle = colors.soft;
        ctx.fillRect(d.x + d.vx * s, d.y + d.vy * s + 300 * s * s, 3, 3);
      }
      ctx.globalAlpha = 1;
      paintFox(now);
      for (const p of pops) {
        const k = (now - p.at) / 800;
        ctx.globalAlpha = 1 - k * k;
        ctx.fillStyle = p.color;
        ctx.font = "700 12px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(p.text, p.x, p.y - 22 * k);
      }
      ctx.globalAlpha = 1;
      if (state && (mode === "running" || mode === "paused")) drawHud(ctx, colors, state, best, now - bestAt < 1200, words.current);
      if (banner && mode === "running") {
        const k = (now - banner.at) / 2200;
        if (k >= 1) banner = null;
        else drawBanner(ctx, colors, banner.phase, Math.min(1, k * 6, (1 - k) * 4), words.current);
      }
    };

    const paintFox = (now: number) => {
      const pose = still();
      let y = 0;
      let squash = 1;
      let alpha = 1;
      let awake = false;
      if (mode === "ready") {
        Object.assign(pose, foxPose("flip", reduced ? INTRO_MS : Math.min(INTRO_MS, now - openedAt)));
      } else if (mode === "over") {
        // The tumble from the moment it catches a paw: roll, sit, shake it off.
        Object.assign(pose, foxPose("tumble", 1550 + (now - overAt)));
        pose.x += 18;
        y = fall.y;
      } else if (state) {
        const fox = state.fox;
        y = fox.y;
        pose.phase = stride;
        if (fox.grounded) {
          // The duck is a crouch, not a squash: legs folded (curl), head held
          // level against the fold, ears pinned back, tail streaming, eyes
          // open. Its top is FOX_BOX.duck; the last 8% is the only squash.
          const c = crouch;
          Object.assign(pose, { stride: 1 + 0.6 * c, curl: 0.85 * c, tilt: -16 * c, ear: -7 * c, tail: 14 * c, stretch: 0.12 * c });
          awake = c > 0.01;
          squash = (1 - 0.08 * c) * (1 - 0.14 * Math.max(0, 1 - (now - landedAt) / 120));
        } else {
          pose.stride = 0.45;
          pose.spin = Math.max(-10, Math.min(12, -fox.vy * 0.012));
          pose.tail = fox.vy > 0 ? 12 : -6;
          pose.tilt = fox.vy > 0 ? -6 : 4;
          pose.ear = -2;
        }
        if (state.time < state.mercy) alpha = Math.floor(now / 70) % 2 ? 0.35 : 1;
        if (state.shield) drawShield(ctx, colors, GROUND - y, now);
      }
      ctx.globalAlpha = alpha;
      drawFox(ctx, pose, FOX_X, GROUND - y, squash, awake);
      ctx.globalAlpha = 1;
    };

    // Keys anywhere in the dialog, bar its buttons: Space on Close closes.
    const host: HTMLElement = surface.closest("dialog") ?? surface;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as Element).closest?.("button, a")) return;
      if (JUMP_KEYS.has(e.key)) {
        e.preventDefault();
        if (!e.repeat) go(performance.now());
      } else if (DUCK_KEYS.has(e.key)) {
        e.preventDefault();
        input.duck = true;
      } else if ((e.key === "p" || e.key === "P") && mode === "running") pause();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (JUMP_KEYS.has(e.key)) input.jump = false;
      else if (DUCK_KEYS.has(e.key)) input.duck = false;
    };
    // A tap jumps (hold it to leap); drag down to duck.
    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      surface.focus();
      pointer = { id: e.pointerId, y: e.clientY };
      try {
        surface.setPointerCapture(e.pointerId);
      } catch {}
      go(performance.now());
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!pointer || e.pointerId !== pointer.id || mode !== "running") return;
      if (e.clientY - pointer.y > 24) {
        input.duck = true;
        input.jump = false;
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!pointer || e.pointerId !== pointer.id) return;
      pointer = null;
      input.jump = input.duck = false;
    };
    const onHidden = () => {
      if (document.hidden) pause();
    };

    host.addEventListener("keydown", onKeyDown);
    host.addEventListener("keyup", onKeyUp);
    surface.addEventListener("pointerdown", onPointerDown);
    surface.addEventListener("pointermove", onPointerMove);
    surface.addEventListener("pointerup", onPointerUp);
    surface.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("blur", pause);
    document.addEventListener("visibilitychange", onHidden);
    run();
    return () => {
      cancelAnimationFrame(frame);
      host.removeEventListener("keydown", onKeyDown);
      host.removeEventListener("keyup", onKeyUp);
      surface.removeEventListener("pointerdown", onPointerDown);
      surface.removeEventListener("pointermove", onPointerMove);
      surface.removeEventListener("pointerup", onPointerUp);
      surface.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("blur", pause);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, []);

  return (
    <div
      ref={surfaceRef}
      tabIndex={0}
      data-autofocus
      role="application"
      aria-label={m.controls}
      data-fox-run={card?.kind ?? "running"}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        position: "relative",
        // As wide as the dialog, unless that would be taller than the window
        // leaves room for: then as wide as the height allows, centred.
        maxWidth: `calc((100dvh - 190px) * ${WIDTH / HEIGHT})`,
        margin: "12px auto 0",
        borderRadius: "var(--fx-radius, 8px)",
        overflow: "hidden",
        // It holds focus the whole time you play, so the ring is the chassis'
        // focus colour drawn as its border rather than an outline around it.
        // An outline, inset, because a box-shadow would paint under the canvas.
        outline: focused ? "2px solid var(--fx-focus, #221f1a)" : "1px solid var(--fx-line, #e6e1d8)",
        outlineOffset: focused ? -2 : -1,
        touchAction: "none",
        userSelect: "none",
        WebkitTapHighlightColor: "transparent",
        cursor: "pointer",
      }}
    >
      <canvas ref={canvasRef} style={{ display: "block", width: "100%", aspectRatio: `${WIDTH} / ${HEIGHT}` }} />
      {card && <RunCard card={card} />}
      <p aria-live="polite" style={srOnly}>
        {said}
      </p>
    </div>
  );
}

const srOnly = { position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)", whiteSpace: "nowrap" } as const;

function RunCard({ card }: { card: Card }) {
  const { fox: m, keys } = useLocale().messages;
  const line = { margin: 0, font: "500 12px/1.4 system-ui, sans-serif", color: "var(--fx-muted, #5e584f)" } as const;
  const big = { margin: 0, font: "650 17px/1.25 system-ui, sans-serif", color: "var(--fx-ink, #221f1a)" } as const;
  const key = {
    display: "inline-block",
    padding: "1px 6px",
    borderRadius: 5,
    border: "1px solid var(--fx-line-strong, #d8d2c6)",
    font: "600 11px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace",
    color: "var(--fx-ink, #221f1a)",
    background: "var(--fx-surface, #ffffff)",
  } as const;
  return (
    <div style={{ position: "absolute", inset: "0 4% 18% 20%", display: "grid", placeItems: "center", pointerEvents: "none" }}>
      <div
        style={{
          display: "grid",
          justifyItems: "center",
          gap: 6,
          padding: "12px 18px",
          borderRadius: "var(--fx-radius-lg, 12px)",
          background: "var(--fx-material-thick, rgba(255, 255, 255, 0.92))",
          textAlign: "center",
        }}
      >
      {card.kind === "ready" && (
        <>
          <p style={big}>
            <kbd style={key}>{keys.space}</kbd> {m.toRun}
          </p>
          <p style={line}>
            <kbd style={key}>↑</kbd> {m.jumpHint} <kbd style={key}>↓</kbd> {m.duckHint}
          </p>
          <p style={line}>{m.rules}</p>
          {card.best > 0 && <p style={line}>{m.bestReadiness(card.best)}</p>}
        </>
      )}
      {card.kind === "paused" && (
        <>
          <p style={big}>{m.paused}</p>
          <p style={line}>
            <kbd style={key}>{keys.space}</kbd> {m.toCarryOn}
          </p>
        </>
      )}
      {card.kind === "over" && (
        <>
          <p style={big}>{m.causes[card.cause]}</p>
          <p style={line}>
            {m.readiness} <strong style={{ color: "var(--fx-ink, #221f1a)" }}>{card.score}</strong>
            {card.beaten ? m.newBest : m.bestAfter(card.best)}
          </p>
          <p style={line}>{reached(card.phase, m)}</p>
          <p style={line}>
            <kbd style={key}>{keys.space}</kbd> {m.toShipAgain}
          </p>
        </>
      )}
      </div>
    </div>
  );
}

const LAST = PHASES.length - 1;
const phaseName = (phase: number, m: FoxMessages) => m.phases[phase] ?? PHASES[phase]?.name ?? "";
const phaseLabel = (phase: number, m: FoxMessages) => (phase < LAST ? m.phaseOf(phase + 1, LAST) : m.handedOver);
function reached(phase: number, m: FoxMessages) {
  if (phase === LAST) return m.reachedLive;
  return m.reachedPhase(phase + 1, LAST, phaseName(phase, m));
}

/** The flip it arrives with runs this long; it is looking at you by the end. */
const INTRO_MS = 2900;
const OUTRO_MS = 3000;

/** `accent` fills shapes; `accentInk` is the accent as text, the chassis'
 *  4.5:1 cut of it (den.css), which three product accents need. */
type Colors = { surface: string; ink: string; muted: string; soft: string; line: string; strong: string; accent: string; accentInk: string; danger: string; success: string };

/** The chassis colours as this product and theme resolve them. Canvas keeps
 *  its previous fill for a value it cannot parse, so each falls back to the
 *  brand token. */
function readColors(el: Element, ctx: CanvasRenderingContext2D): Colors {
  const css = getComputedStyle(el);
  const read = (name: string, fallback: string) => {
    ctx.fillStyle = fallback;
    const value = css.getPropertyValue(name).trim();
    if (value) ctx.fillStyle = value;
    return ctx.fillStyle as string;
  };
  return {
    surface: read("--fx-surface", "#ffffff"),
    ink: read("--fx-ink", "#221f1a"),
    muted: read("--fx-muted", "#5e584f"),
    soft: read("--fx-muted-soft", "#777068"),
    line: read("--fx-line", "#e6e1d8"),
    strong: read("--fx-line-strong", "#d8d2c6"),
    accent: read("--fx-accent", "#e9843a"),
    accentInk: read("--fx-accent-ink", "#221f1a"),
    danger: read("--fx-danger", "#c0362c"),
    success: read("--fx-success", "#2f7b68"),
  };
}

/** The codebase it runs across: rows of code, indented, scrolling slowly. */
const CODE: readonly (readonly number[])[] = [
  [0, 46, 30, 64],
  [16, 28, 70],
  [16, 54, 22, 40],
  [32, 36, 88],
  [32, 24, 52],
  [16, 20],
  [0, 12],
  [0, 58, 34],
];
const CODE_PERIOD = 560;

function drawCode(ctx: CanvasRenderingContext2D, c: Colors, distance: number) {
  ctx.fillStyle = c.line;
  ctx.globalAlpha = 0.7;
  const shift = (distance * 0.2) % CODE_PERIOD;
  for (let copy = 0; copy < 3; copy++) {
    const left = copy * CODE_PERIOD - shift + 150;
    CODE.forEach(([indent, ...words], row) => {
      let x = left + indent! + (row % 3) * 150;
      for (const w of words) {
        ctx.beginPath();
        ctx.roundRect(x, 64 + row * 15, w, 4, 2);
        ctx.fill();
        x += w + 7;
      }
    });
  }
  ctx.globalAlpha = 1;
}

/**
 * Vulpecula, the little fox, as Vulpes' head wears it in gilt
 * (assets/den/v9/vulpes.svg): each star's centre in that drawing's units,
 * and the lines that join them.
 */
const VULPECULA = {
  stars: [[645.8, 660], [699, 714.2], [772, 747], [730.7, 764.3], [677, 796.5], [786, 821.5]],
  lines: [[0, 1], [1, 3], [3, 2], [3, 4], [4, 5]],
} as const;
const SKY_PERIOD = WIDTH + 160;
/** The rest of the sky: faint stars set by the golden ratio, so none clump,
 *  in the band the code used, clear of the score above it. */
const SKY = Array.from({ length: 46 }, (_, i) => ({
  x: ((i * 0.618034) % 1) * SKY_PERIOD,
  y: 62 + ((i * 0.7548777 + 0.31) % 1) * (GROUND - 92),
  bright: i % 7 === 0,
}));
const wrap = (x: number) => ((x % SKY_PERIOD) + SKY_PERIOD) % SKY_PERIOD;

/** The night sky in place of the code: it drifts at a fifth of the code's
 *  speed, as far things do, and Vulpecula drifts with it. */
function drawSky(ctx: CanvasRenderingContext2D, c: Colors, distance: number) {
  const shift = distance * 0.04;
  ctx.fillStyle = c.strong;
  for (const s of SKY) {
    ctx.beginPath();
    ctx.arc(wrap(s.x - shift) - 80, s.y, s.bright ? 1.6 : 1, 0, Math.PI * 2);
    ctx.fill();
  }
  // It starts on the right, clear of the card the run opens with, and is
  // wrapped from off the left edge to off the right, so it never pops.
  const left = wrap(700 - shift) - 100;
  const [x0, y0] = VULPECULA.stars[0];
  const at = (i: number) => [left + (VULPECULA.stars[i]![0] - x0) * 0.62, 70 + (VULPECULA.stars[i]![1] - y0) * 0.62] as const;
  ctx.strokeStyle = c.accent;
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (const [a, b] of VULPECULA.lines) {
    ctx.moveTo(...at(a));
    ctx.lineTo(...at(b));
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.fillStyle = c.accent;
  VULPECULA.stars.forEach((_, i) => {
    const [x, y] = at(i);
    ctx.beginPath();
    for (let p = 0; p < 10; p++) {
      const r = p % 2 ? 1.8 : 4.4;
      const a = -Math.PI / 2 + (p * Math.PI) / 5;
      ctx.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
    }
    ctx.closePath();
    ctx.fill();
  });
}

function drawGround(ctx: CanvasRenderingContext2D, c: Colors, distance: number) {
  ctx.fillStyle = c.strong;
  ctx.fillRect(0, GROUND, WIDTH, 1.5);
  ctx.fillStyle = c.line;
  const period = WIDTH + 40;
  for (let i = 0; i < 26; i++) {
    const x = ((((i * 97 + 13) % period) - distance) % period + period) % period - 20;
    ctx.fillRect(x, GROUND + 6 + ((i * 7) % 11), 2 + (i % 4) * 2, 1.5);
  }
}

function drawThing(ctx: CanvasRenderingContext2D, c: Colors, t: Thing, now: number) {
  const bottom = GROUND - t.y;
  switch (t.kind) {
    case "bug":
      return drawBug(ctx, c, t.x, bottom, t.w, now);
    case "swarm":
      for (let i = 0; i < 3; i++) drawBug(ctx, c, t.x + i * 15, bottom - (i === 1 ? 1 : 0), 16, now + i * 90);
      return;
    case "lock":
      return drawLock(ctx, c, t.x, bottom, t.w, t.h);
    case "page":
      return drawPage(ctx, c, t.x, bottom - Math.sin(now / 180) * 1.5, t.w, t.h, now);
    case "check": {
      const cx = t.x + t.w / 2;
      const cy = bottom - t.h / 2 - Math.sin(now / 260 + t.x / 40) * 1.5;
      ctx.fillStyle = c.success;
      ctx.beginPath();
      ctx.arc(cx, cy, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = c.surface;
      ctx.lineWidth = 2.2;
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(cx - 4, cy);
      ctx.lineTo(cx - 1, cy + 3);
      ctx.lineTo(cx + 4.5, cy - 3.5);
      ctx.stroke();
      return;
    }
    case "probe": {
      const cx = t.x + t.w / 2;
      const cy = bottom - t.h / 2 - Math.sin(now / 300) * 2;
      hexagon(ctx, cx, cy, 11);
      ctx.fillStyle = c.accent;
      ctx.fill();
      ctx.strokeStyle = c.surface;
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(cx - 1.5, cy - 1.5, 4, 0, Math.PI * 2);
      ctx.moveTo(cx + 1.5, cy + 1.5);
      ctx.lineTo(cx + 5, cy + 5);
      ctx.stroke();
      return;
    }
  }
}

function hexagon(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = Math.PI / 6 + (i * Math.PI) / 3;
    ctx.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  ctx.closePath();
}

/** A beetle heading for the fox: head first, six scuttling legs. */
function drawBug(ctx: CanvasRenderingContext2D, c: Colors, x: number, bottom: number, w: number, now: number) {
  const cy = bottom - 6.5;
  const step = Math.sin(now / 45) * 1.5;
  ctx.strokeStyle = c.ink;
  ctx.lineWidth = 1.3;
  ctx.lineCap = "round";
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const lx = x + w * (0.35 + i * 0.2);
    const s = i % 2 ? step : -step;
    ctx.moveTo(lx, cy + 2);
    ctx.lineTo(lx - 3 + s, bottom);
  }
  // Antennae.
  ctx.moveTo(x + 3, cy - 2);
  ctx.lineTo(x - 2, cy - 6);
  ctx.moveTo(x + 4, cy - 3);
  ctx.lineTo(x + 2, cy - 8);
  ctx.stroke();
  ctx.fillStyle = c.danger;
  ctx.beginPath();
  ctx.ellipse(x + w * 0.58, cy, w * 0.4, 5.5, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = c.ink;
  ctx.beginPath();
  ctx.arc(x + w * 0.18, cy, 3.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = c.surface;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x + w * 0.24, cy);
  ctx.lineTo(x + w * 0.96, cy);
  ctx.stroke();
}

/** Vendor lock-in: a padlock, shackle shut. */
function drawLock(ctx: CanvasRenderingContext2D, c: Colors, x: number, bottom: number, w: number, h: number) {
  const body = h * 0.62;
  ctx.strokeStyle = c.muted;
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(x + 5, bottom - body + 1);
  ctx.lineTo(x + 5, bottom - h + w / 2 - 2);
  ctx.arc(x + w / 2, bottom - h + w / 2 - 2, w / 2 - 5, Math.PI, 0);
  ctx.lineTo(x + w - 5, bottom - body + 1);
  ctx.stroke();
  ctx.fillStyle = c.ink;
  ctx.beginPath();
  ctx.roundRect(x, bottom - body, w, body, 3);
  ctx.fill();
  ctx.fillStyle = c.surface;
  ctx.beginPath();
  ctx.arc(x + w / 2, bottom - body * 0.6, 2.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(x + w / 2 - 1, bottom - body * 0.6, 2, body * 0.34);
}

/** The 3am page: an alert that flies in at head height, ringing. */
function drawPage(ctx: CanvasRenderingContext2D, c: Colors, x: number, bottom: number, w: number, h: number, now: number) {
  const top = bottom - h;
  ctx.fillStyle = c.danger;
  ctx.beginPath();
  ctx.roundRect(x, top, w, h, 4);
  ctx.fill();
  ctx.fillStyle = c.surface;
  ctx.font = "800 12px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("!", x + w / 2, top + h / 2 + 0.5);
  ctx.textBaseline = "alphabetic";
  if (Math.floor(now / 160) % 2) {
    ctx.strokeStyle = c.danger;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x + w / 2, top + h / 2, w / 2 + 5, -0.5, 0.5);
    ctx.moveTo(x + w / 2 - (w / 2 + 5) * Math.cos(0.5), top + h / 2 - (w / 2 + 5) * Math.sin(0.5));
    ctx.arc(x + w / 2, top + h / 2, w / 2 + 5, Math.PI + 0.5, Math.PI - 0.5, true);
    ctx.stroke();
  }
}

function drawShield(ctx: CanvasRenderingContext2D, c: Colors, feet: number, now: number) {
  ctx.strokeStyle = c.accent;
  ctx.globalAlpha = 0.5 + 0.2 * Math.sin(now / 200);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.ellipse(FOX_X + 40, feet - 18, 38, 26, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawHud(ctx: CanvasRenderingContext2D, c: Colors, state: RunState, best: number, flash: boolean, m: FoxMessages) {
  const pad = (n: number) => String(Math.min(99999, n)).padStart(5, "0");
  ctx.textAlign = "left";
  ctx.fillStyle = c.muted;
  ctx.font = "600 10px system-ui, sans-serif";
  ctx.fillText(phaseLabel(state.phase, m).toUpperCase(), 14, 20);
  ctx.fillStyle = c.ink;
  ctx.font = "600 12px system-ui, sans-serif";
  ctx.fillText(phaseName(state.phase, m), 14, 36);

  ctx.textAlign = "right";
  ctx.fillStyle = c.muted;
  ctx.font = "600 10px system-ui, sans-serif";
  ctx.fillText(m.hudReadiness, WIDTH - 14, 20);
  ctx.fillStyle = c.ink;
  ctx.font = "700 18px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText(pad(state.score), WIDTH - 14, 40);
  // Only once there is a previous best: a first run has nothing to chase.
  // Passing it turns the line into the news, bold for a moment.
  if (best > 0) {
    ctx.fillStyle = state.beaten ? c.accentInk : c.muted;
    ctx.font = `${flash ? 700 : 500} 11px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillText(`${state.beaten ? m.hudNewBest : m.hudBest} ${pad(Math.max(best, state.score))}`, WIDTH - 14, 56);
  }

  let x = WIDTH - 104;
  if (state.streak > 1) {
    ctx.fillStyle = c.success;
    ctx.font = "700 12px system-ui, sans-serif";
    ctx.fillText(m.streak(state.streak, state.streak === MAX_STREAK), x, 38);
    x -= 64;
  }
  if (state.shield) {
    hexagon(ctx, x - 6, 34, 6);
    ctx.fillStyle = c.accent;
    ctx.fill();
  }
}

function drawBanner(ctx: CanvasRenderingContext2D, c: Colors, phase: number, alpha: number, m: FoxMessages) {
  ctx.globalAlpha = alpha;
  ctx.textAlign = "center";
  ctx.fillStyle = c.accentInk;
  ctx.font = "700 10px system-ui, sans-serif";
  ctx.fillText(phaseLabel(phase, m).toUpperCase(), WIDTH / 2, 76);
  ctx.fillStyle = c.ink;
  ctx.font = "650 18px system-ui, sans-serif";
  ctx.fillText(phaseName(phase, m), WIDTH / 2, 98);
  ctx.globalAlpha = 1;
}

// Fox.tsx's drawing, in the order it paints (tests/fox-run.test.mjs checks
// every path here is still one of Fox.tsx's). The fills are the Codefox
// mark's own, as they are there.
const FAR_LEGS = ["#783822", "#783822"];
const NEAR_LEGS = ["#D66638", "#E9843A"];
const TAIL = [
  { fill: "#E9843A", d: "M44 31L33 29L20 24L5 28L12 38L25 44L37 42L46 36Z" },
  { fill: "#F7A255", d: "M5 28L20 24L33 29L44 31L28 34L16 33Z" },
  { fill: "#DFDFE2", d: "M5 28L20 24L17 31L22 37L12 38Z" },
  { fill: "#D66638", d: "M22 37L28 34L44 31L46 36L37 42L25 44L12 38Z" },
];
const BODY = [
  { fill: "#E9843A", d: "M33 33L42 25L61 24L74 29L77 38L65 43L44 42L35 39Z" },
  { fill: "#F7A255", d: "M33 33L42 25L61 24L54 33Z" },
  { fill: "#D66638", d: "M33 33L54 33L65 43L44 42L35 39Z" },
  { fill: "#E9843A", d: "M54 33L61 24L74 29L65 43Z" },
  { fill: "#DFDFE2", d: "M74 29L77 38L70 43L65 43Z" },
];
const EYE = "#0A0908";
// The tail and body never change shape, so they are parsed once; legs and
// head are new strings every frame.
const parsed = new Map<string, Path2D>();
const part = (d: string) => {
  let p = parsed.get(d);
  if (!p) parsed.set(d, (p = new Path2D(d)));
  return p;
};

/** 72 px wide: the 100-unit drawing at 0.72 px a unit. */
const K = 0.72;
/** Fox.tsx's pose x and y are px on a 60 px fox. */
const POSE_PX = 0.6;

const still = (): FoxPose => ({ ...foxPose("listen", 0), turn: 0, ear: 0 });

/**
 * The fox at rest, standing in profile, as an SVG image URL built from the
 * same paths: the drawing in the console's one line (fox-eggs.ts' foxHello).
 */
export function foxMark(): string {
  const pose = still();
  const head = foxHead(0, 0, false);
  const path = (fill: string, d: string) => `<path fill="${fill}" d="${d}"/>`;
  const svgText = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="4 6 90 50">`,
    ...FAR_LEGS.map((fill, i) => path(fill, foxLeg(i, 0, pose))),
    ...[...TAIL, ...BODY].map(({ fill, d }) => path(fill, d)),
    ...head.facets.map((d, i) => path(FOX_HEAD_FACETS[i]!.fill, d)),
    `<path d="${head.eye}" fill="none" stroke="${EYE}" stroke-width="2" stroke-linecap="round"/>`,
    ...NEAR_LEGS.map((fill, i) => path(fill, foxLeg(i + 2, 0, pose))),
    `</svg>`,
  ].join("");
  return `data:image/svg+xml,${encodeURIComponent(svgText)}`;
}

/**
 * The fox, feet on `feet`, drawn at `left`. The same transforms Fox.tsx
 * writes as SVG attributes, applied to a canvas; `squash` flattens it toward
 * its feet a little on a landing. `awake` keeps the eyes open through a curl
 * (Fox.tsx shuts them past 0.5, which is sleep; here it is a crouch).
 */
function drawFox(ctx: CanvasRenderingContext2D, pose: FoxPose, left: number, feet: number, squash: number, awake = false) {
  const { phase, stride, curl, turn, tilt, tail, stretch, ear, blink, spin } = pose;
  const { bob, sway, lag } = foxGait(phase, stride);
  const look = 1 - Math.abs(turn - 1);
  const deg = Math.PI / 180;
  const about = (x: number, y: number, angle: number) => {
    ctx.translate(x, y);
    ctx.rotate(angle * deg);
    ctx.translate(-x, -y);
  };
  ctx.save();
  ctx.translate(left, feet - 55 * K);
  ctx.scale(K, K);
  ctx.translate(pose.x / POSE_PX, pose.y / POSE_PX);
  // Fox.tsx's transform-origin, 56% 62% of the drawing.
  about(56, 37.2, spin);
  ctx.translate(0, 55);
  ctx.scale(1, squash);
  ctx.translate(0, -55);

  FAR_LEGS.forEach((fill, i) => {
    ctx.fillStyle = fill;
    ctx.fill(new Path2D(foxLeg(i, phase, pose)));
  });
  ctx.save();
  ctx.translate(0, curl * 10 - bob * 0.7);
  about(43, 35, stretch * 12 + sway * 0.8);
  ctx.save();
  about(41, 36, -curl * 22 + Math.sin(phase / 2) * 5 * stride + lag * 2.5 + tail);
  for (const { fill, d } of TAIL) {
    ctx.fillStyle = fill;
    ctx.fill(part(d));
  }
  ctx.restore();
  for (const { fill, d } of BODY) {
    ctx.fillStyle = fill;
    ctx.fill(part(d));
  }
  ctx.translate(-curl * 4, curl * 3 + lag * 0.5);
  about(72, 30, curl * 24 - look * 4 + tilt + sway * 1.2);
  const head = foxHead(turn, ear, (curl > 0.5 && !awake) || blink > 0.5);
  head.facets.forEach((d, i) => {
    ctx.fillStyle = FOX_HEAD_FACETS[i]!.fill;
    ctx.fill(new Path2D(d));
  });
  ctx.strokeStyle = EYE;
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.stroke(new Path2D(head.eye));
  const alpha = ctx.globalAlpha;
  ctx.globalAlpha = alpha * head.farEyeOpacity;
  ctx.stroke(new Path2D(head.farEye));
  ctx.globalAlpha = alpha;
  ctx.restore();
  NEAR_LEGS.forEach((fill, i) => {
    ctx.fillStyle = fill;
    ctx.fill(new Path2D(foxLeg(i + 2, phase, pose)));
  });
  ctx.restore();
}

/**
 * The same fox for another canvas game (the playground's Fox Flight): drawn in its own
 * 100-unit drawing, which the caller has already placed, turned and scaled. `closed`
 * shuts its eyes (a fall), whatever the pose's blink.
 */
export function paintFox(ctx: CanvasRenderingContext2D, pose: FoxPose, closed: boolean) {
  ctx.save();
  ctx.scale(1 / K, 1 / K);
  drawFox(ctx, closed ? { ...pose, blink: 1 } : pose, 0, 55 * K, 1, true);
  ctx.restore();
}
