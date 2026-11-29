/**
 * The graph's keys, in one table. The suite owns ⌘K, `/`, `?`, `g`+letter
 * and `[`; these are the screen's own. `GRAPH_KEYS` is the single description: `resolveKey` reads it to
 * turn a key press into an action, and `GRAPH_SHORTCUTS` is the same rows in the shape the suite's `?`
 * sheet draws (`ShortcutSection`), so the sheet and the behaviour cannot drift apart. Pure: no DOM
 * beyond the structural shape of an event and its target.
 */

export const LENSES = ["atlas", "focus", "path", "tend", "replay"] as const;
export type Lens = (typeof LENSES)[number];

/** What a person reads for each lens: what it shows, never the rework's own word for it (owner: say what things are). */
export const LENS_NAMES: Record<Lens, string> = { atlas: "Overview", focus: "One page", path: "Connection", tend: "Missing links", replay: "Over time" };

/** What each lens shows and what to do in it, in a sentence: drawn under the bar for the lens chosen, and as each button's tip. */
export const LENS_HELP: Record<Lens, string> = {
  atlas: "Every page you can open. Click one to see its links.",
  focus: "One page and what it links to. Click a neighbour to move.",
  path: "How two pages connect. Choose one page, then another.",
  tend: "Pages mentioned somewhere but not linked yet.",
  replay: "Watch pages and links appear in the order they were written.",
};

export type GraphAction =
  | { type: "lens"; lens: Lens }
  | { type: "walk"; step: 1 | -1 }
  | { type: "enter" }
  | { type: "back" }
  | { type: "preview" }
  | { type: "open" }
  | { type: "pin" }
  | { type: "isolate" }
  | { type: "fit" }
  | { type: "reset" }
  | { type: "zoom"; by: "in" | "out" }
  | { type: "replay" }
  | { type: "escape" };

export interface GraphKeyRow {
  /** The action's name, for tests and the sheet. */
  id: string;
  /** `KeyboardEvent.key` values that do it (letters in lower case). */
  keys: readonly string[];
  /** Whether Shift must be held (true), must not be (false), or does not matter (undefined). */
  shift?: boolean;
  /** The caps the `?` sheet draws, one entry per alternative. */
  caps: readonly (string | readonly string[])[];
  label: string;
  /** Rows sharing a role, such as the five lenses, are drawn as one sheet line. */
  sheet: boolean;
  action: GraphAction;
}

const lensRows: GraphKeyRow[] = LENSES.map((lens, k) => ({
  id: `lens-${lens}`,
  keys: [String(k + 1)],
  caps: [String(k + 1)],
  label: `${LENS_NAMES[lens]} lens`,
  sheet: false,
  action: { type: "lens", lens },
}));

export const GRAPH_KEYS: readonly GraphKeyRow[] = [
  ...lensRows,
  { id: "walk-next", keys: ["ArrowRight", "ArrowDown"], caps: ["→", "↓"], label: "Next neighbour", sheet: false, action: { type: "walk", step: 1 } },
  { id: "walk-prev", keys: ["ArrowLeft", "ArrowUp"], caps: ["←", "↑"], label: "Previous neighbour", sheet: false, action: { type: "walk", step: -1 } },
  { id: "enter", keys: ["Enter"], shift: false, caps: ["↵"], label: "Step to the chosen neighbour", sheet: true, action: { type: "enter" } },
  { id: "back", keys: ["Backspace"], caps: ["⌫"], label: "Step back along the trail", sheet: true, action: { type: "back" } },
  { id: "preview", keys: [" ", "o"], shift: false, caps: ["Space", "O"], label: "Read in the side panel", sheet: true, action: { type: "preview" } },
  { id: "open", keys: ["Enter"], shift: true, caps: [["Shift", "↵"]], label: "Open the page", sheet: true, action: { type: "open" } },
  { id: "pin", keys: ["p"], shift: false, caps: ["P"], label: "Pin the focused page (two pins are a path)", sheet: true, action: { type: "pin" } },
  { id: "isolate", keys: ["h"], shift: false, caps: ["H"], label: "Isolate the matches", sheet: true, action: { type: "isolate" } },
  { id: "fit", keys: ["f"], shift: false, caps: ["F"], label: "Fit everything", sheet: true, action: { type: "fit" } },
  { id: "reset", keys: ["0"], caps: ["0"], label: "Reset the view", sheet: true, action: { type: "reset" } },
  { id: "zoom-in", keys: ["+", "="], caps: ["+"], label: "Zoom in", sheet: true, action: { type: "zoom", by: "in" } },
  { id: "zoom-out", keys: ["-", "_"], caps: ["−"], label: "Zoom out", sheet: true, action: { type: "zoom", by: "out" } },
  { id: "replay", keys: ["t"], shift: false, caps: ["T"], label: "Replay the graph growing", sheet: true, action: { type: "replay" } },
  { id: "escape", keys: ["Escape"], caps: ["Esc"], label: "Peel one layer: panel, pins, focus, query", sheet: true, action: { type: "escape" } },
];

/** The rows for the suite's `?` sheet (`ShortcutSection` in packages/brand/react/shortcuts.ts, restated structurally so this file imports nothing). */
export const GRAPH_SHORTCUTS: { title: string; rows: readonly { keys: readonly (string | readonly string[])[]; label: string }[] } = {
  title: "On the graph",
  rows: [
    { keys: ["1", "2", "3", "4", "5"], label: "Atlas, Focus, Path, Tend, Replay" },
    { keys: ["↑", "↓", "←", "→"], label: "Choose among the focused page's neighbours" },
    ...GRAPH_KEYS.filter((r) => r.sheet).map((r) => ({ keys: r.caps, label: r.label })),
  ],
};

/** What the resolver needs of a key event; a DOM `KeyboardEvent` satisfies it. */
export interface KeyLike {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
  target?: unknown;
}

interface TargetLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (name: string) => string | null;
}

const FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const FIELD_ROLES = new Set(["textbox", "combobox", "searchbox", "spinbutton", "listbox"]);
/** Controls Enter and Space already mean something on. */
const PRESSABLE = new Set(["BUTTON", "A", "SUMMARY"]);
const PRESS_ROLES = new Set(["button", "menuitem", "menuitemradio", "menuitemcheckbox", "radio", "tab", "link", "option", "switch", "checkbox"]);

const roleOf = (t: TargetLike) => t.getAttribute?.("role") ?? "";

/** True when typing belongs to the target: a field, a select, anything editable. */
export function isFieldTarget(target: unknown): boolean {
  const t = target as TargetLike | null | undefined;
  if (!t || typeof t !== "object") return false;
  return !!t.isContentEditable || FIELDS.has((t.tagName ?? "").toUpperCase()) || FIELD_ROLES.has(roleOf(t));
}

const isPressable = (target: unknown) => {
  const t = target as TargetLike | null | undefined;
  if (!t || typeof t !== "object") return false;
  return PRESSABLE.has((t.tagName ?? "").toUpperCase()) || PRESS_ROLES.has(roleOf(t));
};

/**
 * The action a key press means on the graph, or null to leave it alone: a held Ctrl, Meta or Alt, a
 * field as the target, a composing IME and, for Enter and Space, a button or link the key already
 * activates are all refused. Escape is the one key that still works from a field, since it peels.
 */
export function resolveKey(e: KeyLike): GraphAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return null;
  const field = isFieldTarget(e.target);
  // A field keeps every key, Escape included: it closes itself first, and the next Esc peels.
  if (field) return null;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if ((key === "Enter" || key === " ") && isPressable(e.target)) return null;
  const shift = !!e.shiftKey;
  for (const row of GRAPH_KEYS) {
    if (!row.keys.includes(key)) continue;
    if (row.shift !== undefined && row.shift !== shift) continue;
    // Shift on a letter or digit is another key; only rows that name Shift, and the sign keys, take it.
    if (shift && row.shift === undefined && !"+=_-".includes(key) && !row.keys.some((k) => k.startsWith("Arrow") || k === "Escape" || k === "Backspace")) continue;
    return row.action;
  }
  return null;
}

/** What Esc takes away: the layers, outermost first. */
export type Layer = "panel" | "lens" | "pins" | "focus" | "query";

export function peel(layers: { panel: boolean; /** A lens panel is open: Path, Tend or the time control. */ lens?: boolean; pins: number; focus: boolean; query: boolean }): Layer | null {
  if (layers.panel) return "panel";
  if (layers.lens) return "lens";
  if (layers.pins > 0) return "pins";
  if (layers.focus) return "focus";
  if (layers.query) return "query";
  return null;
}

/** Pins keep the last two: a third replaces the oldest. A pinned item pressed again is unpinned. */
export function togglePin(pins: readonly number[], item: number): number[] {
  if (pins.includes(item)) return pins.filter((p) => p !== item);
  return [...pins, item].slice(-2);
}
