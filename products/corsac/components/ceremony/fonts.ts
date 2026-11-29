import localFont from "next/font/local";
import { SCRIPT_FONTS as SCRIPT_FONT_VOCABULARY, type ScriptFontId } from "@codefox/shared/signature/index.ts";

/**
 * The three OFL script fonts offered by the adoption modal's Type tab.
 * next/font/local self-hosts them; preload is off because they only render
 * inside the modal. The canvas rasterizer reads the generated font-family
 * off the live preview element, so the hashed family name never needs to be
 * known here.
 *
 * The ids and labels come from `@codefox/shared/signature` — the vocabulary
 * rides the evidence trail, so it is defined once and Pampas offers the same
 * three faces. This file only binds each id to a self-hosted face.
 */

const caveat = localFont({
  src: "../../assets/fonts/caveat/Caveat-Regular.ttf",
  display: "swap",
  preload: false,
});

const dancingScript = localFont({
  src: "../../assets/fonts/dancingscript/DancingScript-Regular.ttf",
  display: "swap",
  preload: false,
});

const greatVibes = localFont({
  src: "../../assets/fonts/greatvibes/GreatVibes-Regular.ttf",
  display: "swap",
  preload: false,
});

const CLASS_NAMES: Record<ScriptFontId, string> = {
  caveat: caveat.className,
  "dancing-script": dancingScript.className,
  "great-vibes": greatVibes.className,
};

export const SCRIPT_FONTS = SCRIPT_FONT_VOCABULARY.map((font) => ({
  id: font.id,
  label: font.label,
  className: CLASS_NAMES[font.id],
}));

export type { ScriptFontId };
