import { chordLabel, type ShortcutSection } from "@/packages/brand/react/shortcuts";

export const REVIEW_KEYS: ShortcutSection = {
  title: "Waiting for you",
  rows: [
    { keys: ["J"], label: "Next ask" },
    { keys: ["K"], label: "Previous ask" },
    { keys: ["Enter"], label: "Open its review" },
    { keys: ["R"], label: "Release it, in its review" },
    { keys: ["B"], label: "Send it back, in its review" },
    { keys: ["Esc"], label: "Close the review" },
  ],
};

/** A list page without a letter of its own is opened from the palette by its name. */
export const pagesWithoutLetters = (mac: boolean): ShortcutSection => ({
  title: "Pages without a letter",
  rows: [{ keys: [chordLabel(mac)], label: "Open Posts, Templates, Forms, Short links, Segments, Topics, Surveys or any other list by typing its name" }],
});
