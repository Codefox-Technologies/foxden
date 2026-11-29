"use client";

import { Segmented } from "@/packages/brand/react/Filter";
import { LENSES, LENS_HELP, LENS_NAMES, type Lens } from "./keymap";

export const VIEWS = [
  { value: "3d", label: "3D" },
  { value: "map", label: "Map" },
  { value: "list", label: "List" },
] as const;

export type View = (typeof VIEWS)[number]["value"];

const LENS_OPTIONS = LENSES.map((lens, k) => ({ value: lens, label: LENS_NAMES[lens], hint: String(k + 1), title: LENS_HELP[lens] }));

/**
 * The lens, at the top centre: the five lenses as one segmented choice. The key that
 * reaches each is drawn only while the bar is hovered or holds focus (graph.css); it stays in each button's name.
 * Under it, one sentence for the lens chosen: what it shows and what to do next.
 */
export function LensBar({ lens, onLens }: { lens: Lens; onLens: (lens: Lens) => void }) {
  return (
    <div className="lib-graph-glass lib-graph-lens" data-graph-reserve>
      <Segmented label="Lens" options={LENS_OPTIONS} value={lens} onValueChange={(v) => onLens(v as Lens)} size="sm" />
      <p className="lib-graph-lens-help" aria-live="polite">{LENS_HELP[lens]}</p>
    </div>
  );
}

/**
 * How the graph is drawn, at the top right: 3D or Map (owner: nobody looking at the graph chooses a
 * list). 3D is offered only where WebGL2 is (`has3d`). The list stays the text twin of every lens, for a keyboard or
 * a screen reader: `AsListDoor` opens it, and while it is the view it is in this switch, which is the way back.
 */
export function ViewBar({ view, onView, has3d }: { view: View; onView: (view: View) => void; has3d: boolean }) {
  // The list is offered here only while it is the view (the way back); its door is `AsListDoor`, for a keyboard.
  const options = VIEWS.filter((v) => (has3d || v.value !== "3d") && (v.value !== "list" || view === "list"));
  return (
    <div className="lib-graph-glass lib-graph-views" data-graph-reserve>
      <Segmented label="View" options={options} value={view} onValueChange={(v) => onView(v as View)} size="sm" />
    </div>
  );
}

/** The list's door: the first stop of the screen for a keyboard, drawn only while it holds focus. */
export function AsListDoor({ onView }: { onView: (view: View) => void }) {
  return (
    <button type="button" className="fx-btn fx-btn-sm lib-graph-as-list" onClick={() => onView("list")}>
      Show the graph as a list
    </button>
  );
}
