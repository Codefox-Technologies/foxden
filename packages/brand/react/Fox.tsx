"use client";

import { useEffect, useRef, useState } from "react";
import { FLIP_LANDS_AT, FOX_DURATION, FOX_HEAD_FACETS, blendPose, ease, foxGait, foxHead, foxLeg, foxPose, r, svg, type FoxAction, type FoxPose } from "./fox-motion";
import { FOX_HEAD, HITSTOP, STILL_MS, composePose, foxFidget, foxFling, foxHop, foxLive, foxLookRound, foxPoke, foxStartle, foxZone, stepLive, type FoxInput } from "./fox-interact";
import { hasPlayed, learnTrick, trickForPoke, type FoxTrick } from "./fox-game";
import { onCelebrate, onFirstCelebration } from "./fox-celebrate";
import { watchLongWait } from "./fox-eggs";
import { FOX_MOMENTS, type FoxGesture, type FoxMoment } from "./fox-moments";
import { safeLocal, safeSession } from "./storage";
import { useLocale } from "./locale";

export { FOX_MOMENTS, type FoxGesture, type FoxMoment } from "./fox-moments";

/**
 * The Codefox fox. Place it by moment, never by gesture: `<Fox moment="empty" />` (fox-moments.ts), so a sleeping
 * fox means "nothing here yet" everywhere. Raw `action` is for older call sites. `celebrates` makes it flip on
 * `celebrate()`, which every success toast calls.
 * The frame loop runs only while something moves. Under reduced motion it is drawn at rest and never moves. After
 * a few fidgets it stays still for good.
 * Decorative: `aria-hidden` and never focused. A client island a server component can render. Sized with inline
 * styles, not ui.css, so it renders the same on a page without the chassis; `className` only places it.
 */

// The Codefox mark's own fills, not chassis colours: the fox is the logo moving, orange in every product.
const box = { display: "block", flex: "none", width: 60, userSelect: "none", touchAction: "none", WebkitTapHighlightColor: "transparent" } as const;

export type FoxProps = (
  | {
    /** What this fox is marking; the gesture follows from it (fox-moments.ts). */
    moment: FoxMoment;
    /** Unavailable when moment selects the gesture. */
    action?: never;
    }
  | {
    /**
     * A raw gesture. Kept for call sites that predate `moment`.
     * @deprecated Pass `moment`: place a fox by what it marks, never by gesture.
     */
    action: FoxGesture;
    /** Unavailable when a legacy action selects the gesture. */
    moment?: never;
    }
) & {
  /** Additional classes on the fox's containing perch. */
  className?: string;
  /** Width in CSS pixels. The pose and pointer coordinates scale together. */
  size?: number;
  /** Paint a visible server frame before the entrance, for route states. */
  initiallyVisible?: boolean;
  /**
   * A one-shot celebration on a fox that is already on screen: change this
   * number (a counter, a timestamp) and the fox plays `cheerWith` once from
   * whatever pose it holds, then settles. For a moment the user made happen
   *, a queue cleared, an item done, never for a timer. Nothing moves under
   * reduced motion, off screen or in a hidden tab.
   */
  cheer?: number;
  /** Gesture played when cheer changes; defaults to hop. */
  cheerWith?: FoxGesture;
  /** Flips on `celebrate()`. Off by default: one fox celebrating per
   *  screen is plenty. `"once"` flips only for the first success of a tab
   *  session, and never again until it is closed. */
  celebrates?: boolean | "once";
  /**
   * Lives out of sight behind the edge under it and comes up only to
   * celebrate: it rises, flips and ducks back down. Pointer-transparent, so
   * what it sits over keeps every click. Use with `celebrates`; it is Rail's
   * `fox`, behind the account block.
   */
  behind?: boolean;
  /**
   * On a browser where somebody has played with the fox (a trick found,
   * fox-game.ts), it greets them with the `welcome` wave instead. Read after
   * mount, so the server's markup never changes. SignInScreen's fox.
   */
  welcomeBack?: boolean;
};

/** A decorative, interactive fox whose gesture follows the screen moment and respects reduced motion. */
export function Fox({ moment, action: gestureProp, className, cheer, cheerWith = "hop", celebrates = false, behind = false, welcomeBack = false, size = 60, initiallyVisible = false }: FoxProps) {
  const [known, setKnown] = useState(false);
  useEffect(() => {
    if (welcomeBack && hasPlayed(safeLocal)) setKnown(true);
  }, [welcomeBack]);
  const action: FoxGesture = known ? FOX_MOMENTS.welcome : moment ? FOX_MOMENTS[moment] : gestureProp!;
  const width = Number.isFinite(size) && size > 0 ? size : 60;
  const scale = width / 60;
  const hider = action === "peek" || action === "hide";
  const foxRef = useRef<SVGSVGElement>(null);
  const foxWords = useLocale().messages.fox;
  const words = useRef(foxWords);
  words.current = foxWords;
  // Says whether it played. A cheer that arrives before the fox can be seen is kept for the moment it first appears.
  const cue = useRef<((gesture: FoxGesture, cheering?: boolean) => boolean) | null>(null);

  useEffect(() => {
    const fox = foxRef.current;
    if (!fox) return;
    const perch = fox.parentElement!;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const body = fox.querySelector<SVGGElement>("[data-fox-body]")!;
    const head = fox.querySelector<SVGGElement>("[data-fox-head]")!;
    const tail = fox.querySelector<SVGGElement>("[data-fox-tail]")!;
    const legs = [...fox.querySelectorAll<SVGPathElement>("[data-fox-leg]")];
    const facets = [...fox.querySelectorAll<SVGPathElement>("[data-fox-facet]")];
    const eye = fox.querySelector<SVGPathElement>("[data-fox-eye]")!;
    const farEye = fox.querySelector<SVGPathElement>("[data-fox-far-eye]")!;
    const key = `fx-fox:${action}`;
    const facing = action === "prowl" ? -1 : 1;
    let frame = 0;
    let elapsed = 0;
    let last = 0;
    let visible = false;
    // The placed gesture, then a backflip whenever enough pokes have earned one.
    let playing = false;
    let gesture: FoxAction = action;
    let poked = false;
    let from: FoxPose | null = null;
    let shown = foxPose(action, 0);
    // The live layer, and the pointer feeding it.
    const live = foxLive();
    let hover: { x: number; y: number } | null = null;
    // Idle fidgets: a few, spaced out, then none until somebody plays.
    let fidgets = 0;
    let fidgetTimer = 0;
    // A cheer kept until the fox can be seen; a file being dragged over the page; when the pointer last moved.
    let pending: FoxGesture | null = null;
    let dragging = false;
    let movedAt = 0;
    let stillTimer = 0;
    // How far down the fox is behind its edge.
    const TUCK = 40;
    const rise = parseFloat(getComputedStyle(perch).getPropertyValue("--fx-motion-slow")) || 260;
    const ducksAt = FLIP_LANDS_AT + 400;
    let tag: HTMLSpanElement | null = null;
    let grab: {
      id: number; x: number; y: number; nowX: number; nowY: number;
      lastX: number; lastT: number; vx: number; dragging: boolean;
    } | null = null;

    // Writes only what changed, so a held pose costs no style or paint work.
    const put = (el: Element, name: string, value: string) => {
      if (el.getAttribute(name) !== value) el.setAttribute(name, value);
    };
    // Remembered rather than read back: the browser normalises a style string, so comparing against fox.style never
    // matches.
    const written = { transform: "", opacity: "", zIndex: "" };
    const style = (name: "transform" | "opacity" | "zIndex", value: string) => {
      if (written[name] !== value) fox.style[name] = written[name] = value;
    };

    const draw = (ms: number) => {
      const target = foxPose(gesture, ms);
      // A route starts at the server's visible pose, then plays its entrance without a jump at hydration.
      if (initiallyVisible && !poked) {
        const entrance = ease(ms / 500);
        target.x *= entrance;
        target.y = (hider && ms < 1000 ? Math.min(target.y, 17) : target.y) * entrance;
      }
      shown = from ? blendPose(from, target, ease(ms / 300)) : target;
      const pose = composePose(shown, live);
      if (behind) pose.y += playing ? TUCK * (1 - ease(ms / rise) + ease((ms - ducksAt) / rise)) : TUCK;
      const { x, y, phase, stride, curl, turn, tilt, tail: tailAngle, stretch, ear, blink, spin } = pose;
      const { bob, sway, lag } = foxGait(phase, stride);
      const look = 1 - Math.abs(turn - 1);
      style("transform", svg`translate(${x * scale}px, ${y * scale}px) scaleX(${facing}) rotate(${spin}deg)`);
      style("opacity", (poked || initiallyVisible) ? "1" : String(r(ease(ms / 250))));
      // Carried, it rides above whatever it is dragged across.
      style("zIndex", live.held.value > 0.01 || Math.abs(live.dx.value) + Math.abs(live.dy.value) > 0.5 ? "30" : "");
      put(body, "transform", svg`translate(0 ${curl * 10 - bob * 0.7}) rotate(${stretch * 12 + sway * 0.8} 43 35)`);
      put(head, "transform", svg`translate(${-curl * 4} ${curl * 3 + lag * 0.5}) rotate(${curl * 24 - look * 4 + tilt + sway * 1.2} 72 30)`);
      put(tail, "transform", svg`rotate(${-curl * 22 + Math.sin(phase / 2) * 5 * stride + lag * 2.5 + tailAngle} 41 36)`);
      legs.forEach((leg, index) => put(leg, "d", foxLeg(index, phase, pose)));
      const closed = (curl > 0.5 && gesture !== "blink") || blink > 0.5;
      const drawn = foxHead(turn, ear, closed);
      facets.forEach((facet, index) => put(facet, "d", drawn.facets[index] ?? ""));
      put(eye, "d", drawn.eye);
      put(farEye, "d", drawn.farEye);
      put(farEye, "opacity", String(drawn.farEyeOpacity));
    };

    const active = () => visible && !document.hidden && !reduced.matches;

    // Fixed to the viewport, so a perch that clips its fox cannot clip the tag.
    const found = (trick: FoxTrick) => {
      const text = learnTrick(safeLocal, trick, words.current);
      if (!text) return;
      tag?.remove();
      const rect = perch.getBoundingClientRect();
      const el = (tag = document.createElement("span"));
      el.ariaHidden = "true";
      el.textContent = text;
      Object.assign(el.style, {
        position: "fixed", left: `${rect.left + rect.width / 2}px`, top: `${rect.top - 6}px`, zIndex: "60",
        transform: "translate(-50%, -100%) translateY(6px)", opacity: "0", pointerEvents: "none", whiteSpace: "nowrap",
        font: "600 11px/1.2 system-ui, sans-serif", padding: "4px 9px", borderRadius: "999px",
        background: "var(--fx-ink, #221f1a)", color: "var(--fx-surface, #ffffff)",
        transition: "opacity 160ms ease-out, transform 240ms cubic-bezier(0.2, 0.8, 0.2, 1)",
      });
      document.body.append(el);
      requestAnimationFrame(() => Object.assign(el.style, { opacity: "1", transform: "translate(-50%, -100%)" }));
      setTimeout(() => (el.style.opacity = "0"), 1800);
      setTimeout(() => el.remove(), 2000);
    };
    // Interactive once it has appeared: before that there is nothing to see.
    const ready = () => active() && fox.dataset.foxState !== "waiting";

    // In the fox's own px (the perch is 60 wide however a page scales it), relative to the head at home, not where a
    // duck or a drag has put it, which would chase itself. x is positive in the direction it faces.
    const toFox = (x: number, y: number) => {
      const rect = perch.getBoundingClientRect();
      const scale = rect.width / 60 || 1;
      const headX = rect.left + (facing === 1 ? FOX_HEAD.x : 60 - FOX_HEAD.x) * scale;
      const headY = rect.top + FOX_HEAD.y * scale;
      return { x: ((x - headX) / scale - live.dx.value) * facing, y: (y - headY) / scale - live.dy.value, scale };
    };
    const input = (now: number): FoxInput => {
      const at = grab?.dragging ? { x: grab.nowX, y: grab.nowY } : hover;
      const { scale } = toFox(0, 0);
      return {
        pointer: at ? toFox(at.x, at.y) : null,
        drag: grab?.dragging ? { x: (grab.nowX - grab.x) / scale, y: (grab.nowY - grab.y) / scale, vx: grab.vx / scale } : null,
        playing,
        hider,
        time: now / 1000,
      };
    };

    // It stops the moment the fox is still.
    const loop = (now: number) => {
      frame = 0;
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60;
      last = now;
      // A hitstop freezes the scripted clock along with the springs.
      if (playing && now / 1000 >= live.until.stop) {
        const before = elapsed;
        elapsed = Math.min(FOX_DURATION, elapsed + dt * 1000);
        // Touchdown from a backflip: hold the exact frame its feet land on.
        if (gesture === "flip" && before < FLIP_LANDS_AT && elapsed >= FLIP_LANDS_AT) {
          elapsed = FLIP_LANDS_AT;
          live.until.stop = now / 1000 + HITSTOP.landing;
        }
        // Behind its edge there is nothing more to see once it has ducked.
        if (elapsed >= (behind ? ducksAt + rise : FOX_DURATION)) {
          playing = false;
          fox.dataset.foxState = "resting";
        }
      }
      // A pointer held still stops flinging the fox.
      if (grab) grab.vx *= Math.exp(-dt * 8);
      const moving = stepLive(live, input(now), dt);
      draw(elapsed);
      if (playing || moving) frame = requestAnimationFrame(loop);
    };
    const run = () => {
      if (frame || !active()) return;
      last = 0;
      frame = requestAnimationFrame(loop);
    };
    const halt = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    // The next fidget, 6 to 15 s from now. After eight it stops for good, so a page left open all day is not
    // twitching.
    const fidget = () => {
      clearTimeout(fidgetTimer);
      if (fidgets >= 8 || behind || !active()) return;
      fidgetTimer = window.setTimeout(() => {
        if (ready() && !playing && !grab) {
          foxFidget(live, performance.now() / 1000, fidgets++, { asleep: shown.curl > 0.5, hider });
          run();
        }
        fidget();
      }, 6000 + Math.random() * 9000);
    };

    // With the pointer still for STILL_MS, the not-found fox looks round over its edge, once per page view, and ducks
    // when the pointer moves.
    const still = () => {
      clearTimeout(stillTimer);
      if (action !== "hide" || live.lookedRound || !active()) return;
      stillTimer = window.setTimeout(() => {
        const now = performance.now();
        if (now - movedAt < STILL_MS || !ready() || playing || grab) {
          if (now - movedAt >= STILL_MS) movedAt = now;
          return still();
        }
        if (foxLookRound(live, now / 1000)) run();
      }, Math.max(0, movedAt + STILL_MS - performance.now()));
    };

    const played = () => safeSession.get(key) !== null;
    const rest = () => {
      halt();
      playing = false;
      elapsed = FOX_DURATION;
      draw(FOX_DURATION);
      fox.dataset.foxState = "resting";
    };
    // Paused, not restarted, when it scrolls out or the tab hides. Marked played as soon as it starts, so a second
    // copy on the next page is already at rest.
    const sync = () => {
      halt();
      clearTimeout(fidgetTimer);
      clearTimeout(stillTimer);
      if (reduced.matches) return rest();
      if (pending && active()) {
        const next = pending;
        pending = null;
        safeSession.set(key, "1");
        return cheerUp(next);
      }
      // Behind its edge it has no entrance: it is only ever seen celebrating.
      if (behind) {
        if (!playing) rest();
        else if (active()) run();
        return;
      }
      if (!movedAt) movedAt = performance.now();
      if (!poked && !playing && elapsed === 0 && played()) {
        rest();
        fidget();
        return still();
      }
      if (!active()) return;
      fidget();
      still();
      if (!poked && !playing && elapsed === 0) {
        safeSession.set(key, "1");
        playing = true;
        fox.dataset.foxState = "playing";
      }
      run();
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? false;
      sync();
    }, { threshold: 0.5 });

    // Blended in from the pose it holds.
    const play = (next: FoxAction) => {
      from = shown;
      gesture = next;
      poked = true;
      elapsed = 0;
      playing = true;
      fox.dataset.foxState = "playing";
      run();
    };
    // A sleeper answers a cheer with a hop and curls back up, so it is still the empty fox when it is done; any other
    // plays `next`.
    const cheerUp = (next: FoxGesture) => {
      if (action !== "curl") return play(next);
      play("curl");
      foxHop(live);
    };

    // A push to the live springs, and now and then an earned backflip.
    const poke = (x: number, y: number) => {
      if (!ready()) return;
      const at = toFox(x, y);
      const asleep = shown.curl > 0.5;
      const trick = trickForPoke(foxZone(at), { asleep, hider });
      const earned = foxPoke(live, at, performance.now() / 1000, { asleep, hider, facing });
      fidgets = 0;
      fidget();
      if (trick) found(trick);
      if (earned === "flip") found("flip");
      if (earned) play(earned);
      else run();
    };

    cue.current = (next, cheering = false) => {
      if (ready()) {
        if (cheering) cheerUp(next);
        else play(next);
        return true;
      }
      if (cheering && !reduced.matches) pending = next;
      return false;
    };

    // It wakes the loop only when the pointer is close enough to matter. A fox behind its edge has nothing to look at;
    // a peeking hider ducks.
    const onHover = (e: MouseEvent & { pointerType?: string }) => {
      if (e.pointerType === "touch" || behind) return;
      movedAt = performance.now();
      if (foxStartle(live, movedAt / 1000)) run();
      hover = { x: e.clientX, y: e.clientY };
      if (frame || !ready()) return;
      const near = toFox(e.clientX, e.clientY);
      if (Math.hypot(near.x, near.y) < 300) run();
    };
    const onLeave = (e: PointerEvent) => {
      if (e.relatedTarget) return;
      hover = null;
      run();
    };
    // No pointer events fire during a drag, so a dragged file is followed here. A sleeper only flicks one ear.
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes("Files")) return;
      if (!dragging && ready() && shown.curl > 0.5 && !behind) {
        foxFidget(live, performance.now() / 1000, 1, { asleep: true, hider });
        run();
      }
      dragging = true;
      onHover(e);
    };
    const onDragDone = (e: DragEvent) => {
      if (!dragging || (e.type === "dragleave" && e.relatedTarget)) return;
      dragging = false;
      hover = null;
      run();
    };
    // Press, and either let go (a poke) or pull (a carry).
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || !ready()) return;
      e.preventDefault();
      grab = { id: e.pointerId, x: e.clientX, y: e.clientY, nowX: e.clientX, nowY: e.clientY, lastX: e.clientX, lastT: e.timeStamp, vx: 0, dragging: false };
      // Keeps the drag when the pointer leaves the fox. It throws if the pointer is already gone; a drag without it
      // still works.
      try {
        perch.setPointerCapture(e.pointerId);
      } catch {}
    };
    const onDrag = (e: PointerEvent) => {
      if (!grab || e.pointerId !== grab.id) return;
      const seconds = Math.max(1, e.timeStamp - grab.lastT) / 1000;
      grab.vx = grab.vx * 0.6 + ((e.clientX - grab.lastX) / seconds) * 0.4;
      grab.lastX = e.clientX;
      grab.lastT = e.timeStamp;
      grab.nowX = e.clientX;
      grab.nowY = e.clientY;
      if (!grab.dragging && !hider && Math.hypot(e.clientX - grab.x, e.clientY - grab.y) > 5) {
        grab.dragging = true;
        perch.style.cursor = "grabbing";
        found("carry");
      }
      if (grab.dragging) run();
    };
    const onUp = (e: PointerEvent) => {
      if (!grab || e.pointerId !== grab.id) return;
      const carried = grab.dragging;
      const { vx } = grab;
      grab = null;
      perch.style.cursor = "grab";
      if (carried) {
        if (foxFling(live, vx / toFox(0, 0).scale, performance.now() / 1000)) found("fling");
        fidgets = 0;
        fidget();
        run();
      }
      else if (e.type === "pointerup") poke(e.clientX, e.clientY);
    };

    if (reduced.matches || played() || behind) rest();
    else draw(0);
    observer.observe(perch);
    document.addEventListener("pointermove", onHover, { passive: true });
    document.addEventListener("pointerout", onLeave, { passive: true });
    document.addEventListener("dragover", onDragOver, { passive: true });
    document.addEventListener("dragleave", onDragDone, { passive: true });
    document.addEventListener("drop", onDragDone, { passive: true });
    perch.addEventListener("pointerdown", onDown);
    perch.addEventListener("pointermove", onDrag);
    perch.addEventListener("pointerup", onUp);
    perch.addEventListener("pointercancel", onUp);
    reduced.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      cue.current = null;
      halt();
      clearTimeout(fidgetTimer);
      clearTimeout(stillTimer);
      tag?.remove();
      observer.disconnect();
      document.removeEventListener("pointermove", onHover);
      document.removeEventListener("pointerout", onLeave);
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("dragleave", onDragDone);
      document.removeEventListener("drop", onDragDone);
      perch.removeEventListener("pointerdown", onDown);
      perch.removeEventListener("pointermove", onDrag);
      perch.removeEventListener("pointerup", onUp);
      perch.removeEventListener("pointercancel", onUp);
      reduced.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [action, hider, scale, initiallyVisible, behind]);

  useEffect(() => {
    if (cheer) cue.current?.(cheerWith, true);
  }, [cheer, cheerWith]);

  useEffect(() => {
    if (!celebrates) return;
    const flip = () => cue.current?.(FOX_MOMENTS.success) ?? false;
    return celebrates === "once" ? onFirstCelebration(safeSession, "fx-fox:celebrated", flip) : onCelebrate(flip);
  }, [celebrates]);

  return (
    // A peek or a hide rises from behind an edge, so its box has to hide it first.
    <span
      className={className}
      style={{
        ...box,
        width,
        ...(hider ? { height: 34 * scale, overflow: "hidden", cursor: "pointer" } : { height: 36 * scale, cursor: "grab" }),
        ...(behind ? { pointerEvents: "none" } : {}),
      }}
      aria-hidden="true"
    >
      {/* Route states paint this first pose even before hydration. */}
      <svg
        ref={foxRef}
        viewBox="0 0 100 60"
        style={{ position: "relative", display: "block", width, height: 36 * scale, overflow: "visible", opacity: initiallyVisible ? 1 : 0, transformOrigin: "56% 62%" }}
        aria-hidden="true"
        focusable="false"
        data-fox-state="waiting"
      >
        <path data-fox-leg fill="#783822" d="M40 35H46L48 46L45 53H48V55H41L43 45Z" />
        <path data-fox-leg fill="#783822" d="M65 35H71L69 45L70 53H73V55H67L65 45Z" />
        <g data-fox-body>
          <g data-fox-tail>
            <path fill="#E9843A" d="M44 31L33 29L20 24L5 28L12 38L25 44L37 42L46 36Z" />
            <path fill="#F7A255" d="M5 28L20 24L33 29L44 31L28 34L16 33Z" />
            <path fill="#DFDFE2" d="M5 28L20 24L17 31L22 37L12 38Z" />
            <path fill="#D66638" d="M22 37L28 34L44 31L46 36L37 42L25 44L12 38Z" />
          </g>
          <path fill="#E9843A" d="M33 33L42 25L61 24L74 29L77 38L65 43L44 42L35 39Z" />
          <path fill="#F7A255" d="M33 33L42 25L61 24L54 33Z" />
          <path fill="#D66638" d="M33 33L54 33L65 43L44 42L35 39Z" />
          <path fill="#E9843A" d="M54 33L61 24L74 29L65 43Z" />
          <path fill="#DFDFE2" d="M74 29L77 38L70 43L65 43Z" />
          <g data-fox-head>
            {FOX_HEAD_FACETS.map((facet, index) => (
              <path key={index} data-fox-facet fill={facet.fill} d={`M${facet.profile.join(" ")}Z`} />
            ))}
            <path data-fox-eye d="M81 25L82 25" fill="none" stroke="#0A0908" strokeWidth="2" strokeLinecap="round" />
            <path data-fox-far-eye d="M85 25L83 26" fill="none" stroke="#0A0908" strokeWidth="2" strokeLinecap="round" opacity="0" />
          </g>
        </g>
        <path data-fox-leg fill="#D66638" d="M40 35H46L48 46L45 53H48V55H41L43 45Z" />
        <path data-fox-leg fill="#E9843A" d="M65 35H71L69 45L70 53H73V55H67L65 45Z" />
      </svg>
    </span>
  );
}

/**
 * Loading's fox for a long wait: nothing at first, then, once the wait has
 * run past LONG_WAIT_MS (fox-eggs.ts), a 40px `waiting` fox, listening for
 * what is on its way. It stands in the skeleton's bottom right-hand corner
 * from a row of no height, so nothing on the page moves and it covers only
 * placeholders; it goes when the content arrives and Loading unmounts, and
 * one Loading shows it once.
 */
export function WaitingFox() {
  const [due, setDue] = useState(false);
  useEffect(() => watchLongWait(() => setDue(true)), []);
  return due ? (
    <span style={{ display: "flex", justifyContent: "flex-end", alignItems: "flex-end", height: 0 }} data-fox-wait="">
      <Fox moment="waiting" size={40} />
    </span>
  ) : null;
}
