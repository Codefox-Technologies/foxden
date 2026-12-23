"use client";

import { Check } from "lucide-react";
import { BOARD_COLOURS, BOARD_ICONS, type BoardColour, type BoardIcon, type BoardLook } from "@/lib/ui/board-look";
import { LazyPopover } from "@/components/views/configure/Lazy";
import { BoardTile } from "./BoardTile";

const COLOUR_NAMES: Record<BoardColour, string> = {
  sky: "Blue", plum: "Purple", moss: "Green", clay: "Orange", indigo: "Indigo", teal: "Teal", rose: "Red", sand: "Yellow",
};
const ICON_NAMES: Record<BoardIcon, string> = {
  wrench: "Wrench", package: "Parcel", box: "Box", folder: "Folder", truck: "Van", users: "People", receipt: "Receipt", file: "Document",
  clipboard: "Clipboard", alert: "Warning", calendar: "Calendar", target: "Target", layers: "Layers", home: "Building", megaphone: "Megaphone", grid: "Grid",
};

/** "Automatic" hands that half back to the derivation: the colour from the board, the icon from its name. */
export function BoardFacePicker({ face, look, label, onPick }: {
  face: { colour: BoardColour; icon: BoardIcon };
  look: BoardLook | null;
  label: string;
  onPick: (look: BoardLook | null, summary: string) => void;
}) {
  const chosen = look ?? {};
  const pick = (next: BoardLook, summary: string) => {
    const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v)) as BoardLook;
    onPick(Object.keys(clean).length ? clean : null, summary);
  };
  return (
    <LazyPopover className="sx-bh-face" label={label} panelLabel="Board colour and icon" panelClass="sx-face-panel"
      trigger={<BoardTile colour={face.colour} icon={face.icon} size="lg" />}>
      <p className="sx-panel-title">Colour</p>
      <div className="sx-face-grid" role="radiogroup" aria-label="Colour">
        <button type="button" role="radio" aria-checked={!chosen.colour} className="sx-face-swatch sx-face-auto" title="Automatic" aria-label="Automatic colour"
          onClick={() => pick({ ...chosen, colour: undefined }, "The board takes its colour automatically")}>A</button>
        {BOARD_COLOURS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={chosen.colour === c} className="sx-face-swatch" data-colour={c} title={COLOUR_NAMES[c]} aria-label={COLOUR_NAMES[c]}
            onClick={() => pick({ ...chosen, colour: c }, `Coloured the board ${COLOUR_NAMES[c].toLowerCase()}`)}>
            {chosen.colour === c && <Check size={14} strokeWidth={2.5} aria-hidden />}
          </button>
        ))}
      </div>
      <p className="sx-panel-title">Icon</p>
      <div className="sx-face-grid" role="radiogroup" aria-label="Icon">
        <button type="button" role="radio" aria-checked={!chosen.icon} className="sx-face-icon sx-face-auto" title="Automatic" aria-label="Automatic icon"
          onClick={() => pick({ ...chosen, icon: undefined }, "The board takes its icon automatically")}>A</button>
        {BOARD_ICONS.map((i) => (
          <button key={i} type="button" role="radio" aria-checked={chosen.icon === i} className="sx-face-icon" title={ICON_NAMES[i]} aria-label={ICON_NAMES[i]}
            onClick={() => pick({ ...chosen, icon: i }, `Gave the board the ${ICON_NAMES[i].toLowerCase()} icon`)}>
            <BoardTile colour={face.colour} icon={i} size="md" />
          </button>
        ))}
      </div>
    </LazyPopover>
  );
}
