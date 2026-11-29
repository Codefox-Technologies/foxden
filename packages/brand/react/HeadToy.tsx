"use client";

import { useEffect, useRef, useState, type ComponentProps } from "react";
import { cx } from "./cx";
import { SUITE_HEADS } from "./suite-heads.data";

/** The props of `HeadToy`. */
export interface HeadToyProps extends Omit<ComponentProps<"button">, "children" | "type"> {
  /** The app, as a registry id (`packages/shared/src/apps/registry.ts`). */
  app: string;
  /** The accessible name of the button, such as "Poke Arctic". */
  label: string;
  /** What the head says when poked, in turn. Left out, it only hops. */
  lines?: readonly string[];
  /** Width in CSS pixels; the caller may size it with `className` instead. */
  size?: number;
  /** How far it leans toward the pointer, in degrees (default 9). */
  lean?: number;
}

const BUBBLE_MS = 1900;

/**
 * An app's head as a toy, for a page that presents the apps and wants them to feel alive (the
 * Foxden playground's front door). It leans toward the pointer while it is on screen, hops when
 * it is poked (a click, a tap, Enter or Space: it is a real button), turns a full circle every
 * fifth poke, and can say one of its `lines` in a small bubble, which a screen reader hears too.
 *
 * Cheap and polite: one pointer listener per head, coalesced to one write a frame, attached only
 * while the head is on screen, writing two custom properties that drive a transform. Under
 * reduced motion it never leans, hops or turns; the bubble still answers. It carries
 * `data-onscreen` while it can be seen, so a page can run idle motion of its own only then.
 * Over `css/kit/marks.css`.
 */
export function HeadToy({ app, label, lines = [], size, lean = 9, className, style, onClick, ...props }: HeadToyProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const [pokes, setPokes] = useState(0);
  const [said, setSaid] = useState<string | null>(null);
  const timer = useRef(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let x = 0;
    let y = 0;
    const write = () => {
      frame = 0;
      const box = el.getBoundingClientRect();
      const dx = x - (box.left + box.width / 2);
      const dy = y - (box.top + box.height / 2);
      // A soft curve: near pointers turn it a lot, far ones only a little, never past `lean`.
      const reach = Math.max(window.innerWidth, 1) * 0.6;
      const tx = Math.max(-1, Math.min(1, dx / reach));
      const ty = Math.max(-1, Math.min(1, dy / reach));
      el.style.setProperty("--fx-head-turn", `${(tx * lean).toFixed(2)}deg`);
      el.style.setProperty("--fx-head-nod", `${(-ty * lean * 0.7).toFixed(2)}deg`);
    };
    const onMove = (event: PointerEvent) => {
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = requestAnimationFrame(write);
    };
    const settle = () => {
      el.style.setProperty("--fx-head-turn", "0deg");
      el.style.setProperty("--fx-head-nod", "0deg");
    };
    let listening = false;
    const listen = (on: boolean) => {
      if (on === listening) return;
      listening = on;
      if (on) window.addEventListener("pointermove", onMove, { passive: true });
      else {
        window.removeEventListener("pointermove", onMove);
        cancelAnimationFrame(frame);
        frame = 0;
        settle();
      }
    };
    let visible = false;
    const update = () => listen(visible && !reduced.matches);
    const observer = new IntersectionObserver(entries => {
      visible = entries[entries.length - 1]!.isIntersecting;
      // Exposed so a page can run its own idle motion only while the head can be seen.
      el.toggleAttribute("data-onscreen", visible);
      update();
    });
    observer.observe(el);
    reduced.addEventListener("change", update);
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", update);
      listen(false);
    };
  }, [lean]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const poke: ComponentProps<"button">["onClick"] = event => {
    onClick?.(event);
    const next = pokes + 1;
    setPokes(next);
    if (lines.length) {
      setSaid(lines[(next - 1) % lines.length]!);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setSaid(null), BUBBLE_MS);
    }
  };

  const src = SUITE_HEADS[app];
  if (!src) return null;
  // Every fifth poke turns a full circle; the others hop. Two names for one hop, so each poke
  // restarts the animation without remounting the art.
  const move = pokes === 0 ? undefined : pokes % 5 === 0 ? "spin" : pokes % 2 ? "hop" : "hop-again";
  return (
    <button
      ref={ref}
      type="button"
      className={cx("fx-head-toy", className)}
      aria-label={label}
      style={size ? { width: size, ...style } : style}
      onClick={poke}
      {...props}
    >
      <span className="fx-head-toy-face" data-move={move}>
        <img src={src} alt="" draggable={false} />
      </span>
      {said && <span className="fx-head-toy-bubble" aria-hidden="true">{said}</span>}
      <span className="fx-sr-only" aria-live="polite">{said ?? ""}</span>
    </button>
  );
}
