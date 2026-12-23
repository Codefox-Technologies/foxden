/** Palette keys, never free hex. */
export const CHIP_COLOURS = ["grey", "clay", "sand", "moss", "teal", "sky", "indigo", "plum", "rose"] as const;
export type ChipColour = (typeof CHIP_COLOURS)[number];
export const isChipColour = (v: unknown): v is ChipColour => typeof v === "string" && (CHIP_COLOURS as readonly string[]).includes(v);

export const COLOUR_NAMES: Record<ChipColour, string> = {
  grey: "Grey", clay: "Orange", sand: "Yellow", moss: "Green", teal: "Teal", sky: "Blue", indigo: "Indigo", plum: "Purple", rose: "Red",
};
const BY_NAME = new Map<string, ChipColour>([
  ...CHIP_COLOURS.map((k) => [k, k] as [string, ChipColour]),
  ...CHIP_COLOURS.map((k) => [COLOUR_NAMES[k].toLowerCase(), k] as [string, ChipColour]),
  ["gray", "grey"], ["violet", "plum"], ["pink", "rose"], ["navy", "indigo"],
]);
/** A colour column's value from a key or its name ("sky", "Blue"); null when it isn't one. */
export const parseColour =(input: string): ChipColour | null => BY_NAME.get(input.trim().toLowerCase()) ?? null;
