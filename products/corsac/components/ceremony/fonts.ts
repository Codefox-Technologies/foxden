import localFont from "next/font/local";
import { SCRIPT_FONTS as SCRIPT_FONT_VOCABULARY, type ScriptFontId } from "@codefox/shared/signature/index.ts";

/**
 * The ids and labels come from `@codefox/shared/signature`, because the face's name is part of the evidence
 * trail; this file only binds each id to a self-hosted face. preload is off: they render only inside the
 * modal.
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
