/**
 * The product step's prompt: a grouped multiselect with a LIVE resource budget
 * under the rows. NOT `@clack/prompts`' `groupMultiselect`: its closed
 * `render()` has no footer slot and no selection hook, so totals could only
 * print after the prompt returned. So we drive `@clack/core`'s
 * `GroupMultiSelectPrompt`, which calls `render()` on every state change with
 * `value` and `cursor` in hand; our own row styling then goes through
 * `Capabilities`, so `--ascii`, `NO_COLOR` and `TERM=dumb` degrade as
 * elsewhere. Navigation, toggling, cancel, validation and frame diffing stay in
 * `@clack/core`. No scrolling: the `rows.length` guard in `productPrompt` is
 * where a bigger catalog gets noticed.
 */

import { GroupMultiSelectPrompt } from "@clack/core";
import type { Readable, Writable } from "node:stream";
import type { Capabilities } from "../../term/capabilities.ts";
import { MOTION } from "../../term/motion.ts";
import { asciify, ellipsis, paint, symbol, truncate } from "../../term/render.ts";
import { BUDGET_REVEAL_MS, budgetReveal } from "./select-products.ts";

export interface Option {
  value: string;
  label: string;
  hint: string;
}

export interface ProductPromptInput {
  /** Grouped exactly as `@clack/core` wants them: one heading per family. */
  options: Record<string, Option[]>;
  /** The live budget, recomputed every frame. Passed in, not imported, so this
   * stays a renderer (the arithmetic is `select-products.ts`'s). `reveal` is the
   * first draw's fill, 0 → 1. */
  budget: (picked: readonly string[], reveal: number) => string[];
  caps: Capabilities;
  message: string;
  /** Test seam: the streams `@clack/core` uses; default the real terminal. */
  io?: { input?: Readable; output?: Writable };
  /** The caller's `motion(...)`; off, meters draw at value from frame one. */
  motion?: boolean;
  now?: () => number;
  setTimeoutImpl?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutImpl?: (h: ReturnType<typeof setTimeout>) => void;
}

/** Every glyph, chosen once behind `caps.unicode`: a renderer picks its own
 * ASCII spelling rather than leaving it to `asciify` (`term/render.ts`). */
function glyphs(caps: Capabilities) {
  return caps.unicode
    ? { bar: "│", end: "└", head: "◆", on: "●", off: "○", cursor: "▸" }
    : { bar: "|", end: "+", head: ">", on: "[x]", off: "[ ]", cursor: ">" };
}

/** The grouped multiselect with the budget under it. Returns picked ids or a
 * cancel symbol: `select-products.ts`'s `prompt` seam contract. */
export function productPrompt({
  options,
  budget: budgetFor,
  caps,
  message,
  io = {},
  motion = true,
  now = Date.now,
  setTimeoutImpl = (fn, ms) => setTimeout(fn, ms),
  clearTimeoutImpl = (h) => clearTimeout(h),
}: ProductPromptInput): Promise<string[] | symbol> {
  const g = glyphs(caps);

  // Reveal: the first frame with a budget starts a clock and a timer re-renders
  // at the bar's frame rate until the meters fill. `@clack/core` exposes no
  // re-render but binds `render` for `resize`, so calling it is its own path.
  let revealStart: number | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const reveal = (): number => {
    if (!motion) return 1;
    if (revealStart === null) return 1;
    return budgetReveal((now() - revealStart) / BUDGET_REVEAL_MS);
  };
  const stopReveal = (): void => {
    if (timer !== null) clearTimeoutImpl(timer);
    timer = null;
  };
  const gutter = (role: "dim" | "accent" = "dim") => paint(caps, g.bar, role);
  // Gutter glyph plus two spaces; a wrapped row desyncs the frame diff.
  const rowWidth = Math.max(20, caps.columns - (g.bar.length + 2));
  // `truncate`'s default tail is a unicode ellipsis: undrawable in ASCII.
  const tail = ellipsis(caps);

  const prompt: GroupMultiSelectPrompt<Option> = new GroupMultiSelectPrompt<Option>({
    options,
    required: true,
    input: io.input,
    output: io.output,
    validate(value) {
      if (value === undefined || value.length === 0) return "Pick at least one product (space to select).";
      return undefined;
    },
    render(this: Omit<GroupMultiSelectPrompt<Option>, "prompt">): string {
      const picked = this.value ?? [];
      const head = `${paint(caps, g.head, "accent")}  ${asciify(caps, message)}`;

      if (this.state === "submit" || this.state === "cancel") {
        stopReveal();
        const names = this.options
          .filter((o) => o.group !== true && picked.includes(o.value))
          .map((o) => o.label.split("  ")[0]!.trim());
        const tail =
          this.state === "cancel"
            ? paint(caps, "cancelled", "dim")
            : paint(caps, names.join(", ") || "nothing", "dim");
        return `${gutter()}\n${symbol(caps, this.state === "cancel" ? "fail" : "ok")}  ${asciify(caps, message)}\n${gutter()}  ${tail}`;
      }

      const optionLines = this.options.map((option, i) => {
        const isGroup = option.group === true;
        const on = isGroup ? this.isGroupSelected(String(option.value)) : picked.includes(option.value);
        const active = i === this.cursor;
        const mark = paint(caps, on ? g.on : g.off, on ? "ok" : "dim");
        const indent = isGroup ? "" : "  ";
        const body = isGroup
          ? paint(caps, asciify(caps, option.label), "heading")
          : asciify(caps, option.label) + (option.hint ? paint(caps, `  ${option.hint}`, "dim") : "");
        const cursor = active ? paint(caps, g.cursor, "accent") : " ";
        return truncate(`${cursor} ${indent}${mark} ${body}`, rowWidth, tail);
      });

      if (motion && revealStart === null && picked.length > 0) {
        revealStart = now();
        const tick = (): void => {
          timer = null;
          // Render first, then decide, so the last frame lands on the value.
          (prompt as unknown as { render(): void }).render();
          if (now() - revealStart! < BUDGET_REVEAL_MS) timer = setTimeoutImpl(tick, MOTION.barFrameMs);
        };
        timer = setTimeoutImpl(tick, MOTION.barFrameMs);
      }
      const budget = budgetFor(picked, reveal()).map((line) => `${gutter()}  ${line}`);
      const error =
        this.state === "error" ? [`${gutter()}  ${paint(caps, asciify(caps, this.error), "warn")}`] : [];

      return [
        gutter(),
        head,
        ...optionLines.map((line) => `${gutter("accent")}  ${line}`),
        gutter(),
        ...budget,
        ...error,
        paint(caps, g.end, "dim"),
      ].join("\n");
    },
  });

  return prompt.prompt() as Promise<string[] | symbol>;
}
