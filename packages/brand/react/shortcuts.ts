/**
 * The shortcut sheet, generated from `keys.ts` and the product's `goToLetters`
 * map so a moved `g` letter is never out of date. Products pass only their own
 * extra sections. Each builder takes the words as a trailing argument, so a
 * product with a LocaleProvider passes `useLocale().messages`.
 */
import { goCaps } from "./keys.ts";
import { KEYS_MESSAGES, type KeysMessages } from "./messages/keys.ts";
import { PALETTE_MESSAGES, type PaletteMessages } from "./messages/palette.ts";

/**
 * One entry of a row: a key, or a combination pressed together, one cap per
 * key (`["Ctrl", "Shift", "↑"]`). A combination is drawn as its caps side by
 * side, never with "or" or "then" between them.
 */
export type ShortcutKey = string | readonly string[];

export type ShortcutRow = {
  /** Alternatives for the same thing, or (with `sequence`) pressed one after the other. Each is a key or a combination. */
  keys: readonly ShortcutKey[];
  label: string;
  sequence?: boolean;
};

/** The caps one entry draws: a key alone is one cap, a combination one cap per key. */
export const capsOf = (key: ShortcutKey): readonly string[] => (typeof key === "string" ? [key] : key);

export type ShortcutSection = { title: string; rows: readonly ShortcutRow[] };

/** The words the sheet's builders use: the palette's and the key caps'. */
export type ShortcutWords = { palette: PaletteMessages; keys: Pick<KeysMessages, "ctrl"> };
const ENGLISH: ShortcutWords = { palette: PALETTE_MESSAGES, keys: KEYS_MESSAGES };

export function chordLabel(mac: boolean, keys: Pick<KeysMessages, "ctrl"> = KEYS_MESSAGES): string {
  return mac ? "⌘K" : `${keys.ctrl} K`;
}

export function everywhere(
  goTo: ReadonlyMap<string, { label: string }>,
  { mac, sidebar = true }: { mac: boolean; sidebar?: boolean },
  { palette: m, keys }: ShortcutWords = ENGLISH,
): ShortcutSection {
  const rows: ShortcutRow[] = [
    { keys: [chordLabel(mac, keys)], label: m.commandPalette },
    { keys: ["?"], label: m.showShortcuts },
    { keys: ["/"], label: m.searchThisPage },
  ];
  if (sidebar) rows.push({ keys: ["["], label: m.toggleSidebar });
  for (const [letter, destination] of goTo)
    rows.push({ keys: ["g", letter], label: m.goTo(destination.label), sequence: true });
  return { title: m.everywhere, rows };
}

/**
 * A rail row's tooltip: its name and the whole chord that reaches it, "Home (G
 * then H)", from the letter `goToLetters` gave it, the one `SuiteKeys` listens
 * for and Help lists.
 */
export function goTitle(label: string, letter: string, m: Pick<PaletteMessages, "goChord"> = PALETTE_MESSAGES): string {
  return m.goChord(label, ...goCaps(letter));
}

export function inThePalette(mac: boolean, { palette: m, keys }: ShortcutWords = ENGLISH): ShortcutSection {
  return {
    title: m.inThePalette,
    rows: [
      { keys: ["↑", "↓"], label: m.moveThroughResults },
      { keys: ["↵"], label: m.choose },
      { keys: [mac ? "⌘↵" : `${keys.ctrl} ↵`], label: m.openInNewTab },
      { keys: ["→"], label: m.moreActions },
      { keys: ["⌫"], label: m.back },
    ],
  };
}
