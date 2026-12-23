import { isChipColour } from "@/lib/core/fields/colours";

const key = (c: string | null | undefined) => (c && isChipColour(c) ? c : "grey");

export function ColourDot({ colour }: { colour: string | null | undefined }) {
  return <span className="wl-dot" data-colour={key(colour)} aria-hidden="true" />;
}

/** The colour's tint as the ground and its ink as the text, which meets AA on every key (app/colours.css). */
export function ColourChip({ colour, label }: { colour: string | null | undefined; label: string }) {
  return <span className="sx-pill" data-colour={key(colour)}><span>{label}</span></span>;
}

export function ColourFill({ colour, label }: { colour: string | null | undefined; label: string }) {
  return <span className="sx-fill" data-colour={key(colour)}><span>{label}</span></span>;
}
