export const TONES = ["neutral", "accent", "good", "warning", "serious", "outline"] as const;

export type Tone = (typeof TONES)[number];

/**
 * For a value that is one of several kinds of thing rather than good or bad. The colours are brand tokens
 * (`.tag-*` in globals.css), contrast tested there. A pipeline stage stores one (`pipeline_stages.color`);
 * elsewhere the code decides.
 */
export const HUES = ["blue", "teal", "green", "yellow", "orange", "red", "pink", "purple", "gray"] as const;

export type Hue = (typeof HUES)[number];

export const isHue = (value: string): value is Hue => (HUES as readonly string[]).includes(value);

/**
 * The same one wherever that value is drawn. Red and grey are left out: red reads as trouble and grey as
 * nothing. Two values can share a hue.
 */
export function hueFor(value: string): Hue {
  const open = ["blue", "teal", "purple", "orange", "pink", "green", "yellow"] as const;
  let hash = 0;
  for (const char of value.trim().toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return open[hash % open.length]!;
}

/**
 * Each family wears one hue wherever it is drawn, never by its place in a chart. Green is left to a win
 * and red to a loss. `data-viz="leads"` on a card points its `--viz-focus` at that hue; `--viz-leads`
 * names it outright. The hues are in globals.css.
 */
const VIZ_FAMILIES = ["pipeline", "leads", "outreach", "meetings", "ai", "emails", "partners"] as const;

export type VizFamily = (typeof VIZ_FAMILIES)[number];
