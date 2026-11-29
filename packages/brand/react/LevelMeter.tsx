import type { ComponentProps, CSSProperties } from "react";
import { cx } from "./cx";

/** How the track reads when the level itself says nothing: a muted line, a parked one, one that cannot be measured. */
export type LevelTrack = "plain" | "danger" | "still" | "hatched" | "hairline" | "dotted";

export interface LevelMeterProps extends Omit<ComponentProps<"span">, "children"> {
  /** How many segments the track is cut into; defaults to 32. Read back by the painter from `data-segments`. */
  segments?: number;
  /** The lit colour: neutral (the grey mark) or ink; defaults to neutral. Never the accent: a level is not a choice. */
  tone?: "neutral" | "ink";
  /**
   * The track under the level, for what the level cannot say: `danger` a muted line the viewer can open again,
   * `still` a line parked on purpose (on hold), `hatched` a line not connected yet or held for someone else,
   * `hairline` a line with no sound, `dotted` one waiting to be answered. Defaults to plain.
   */
  track?: LevelTrack;
}

/**
 * A live sound level: a segmented track and a canvas over it, drawn by `paintMeter` (level-meter.ts) off the main
 * thread, ten times a second if need be, with no render per sample. The host span is the ref a sampler holds; its
 * first child is the canvas. Hidden from assistive technology: the words beside it ("talking", "muted") carry the state,
 * because a reading that changes ten times a second is not something to announce.
 */
export function LevelMeter({ segments = 32, tone = "neutral", track = "plain", className, style, ...props }: LevelMeterProps) {
  return <span aria-hidden="true" {...props} className={cx("fx-level", className)} data-tone={tone} data-track={track} data-segments={segments}
    style={{ "--fx-level-n": segments, ...style } as CSSProperties}>
    <canvas className="fx-level-fill" />
  </span>;
}
