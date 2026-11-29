/**
 * The colours a configured value can wear (an option, a lead stage, a
 * pipeline stage), named for what they mean rather than for a hue.
 *
 * These are the Badge's tone words (`components/ui.tsx`), and that is where
 * each one becomes a chip colour from the suite's chassis, with its dark cut
 * and its contrast already checked. So a stored tone can never be a colour
 * nobody measured, and no product file holds a hex (AGENTS.md). `BADGE_TONE`
 * is typed against this list, so a word added here without a chip there, or
 * the other way round, fails the type check.
 */
export const TONES = ["neutral", "accent", "good", "warning", "serious", "outline"] as const;

export type Tone = (typeof TONES)[number];

/**
 * The categorical hues (Dorian): a soft ground and its ink each,
 * for a value that is one of several kinds of thing rather than good or bad —
 * a lead's stage, an opportunity's stage, a source. `Badge tone="blue"` draws
 * one; the colours are Fennec's brand tokens (`.tag-*` in globals.css), each
 * pair measured in packages/brand's contrast tests. A pipeline stage stores
 * one (`pipeline_stages.color`, Corwin); elsewhere the code decides
 * which value wears which hue.
 */
export const HUES = ["blue", "teal", "green", "yellow", "orange", "red", "pink", "purple", "gray"] as const;

export type Hue = (typeof HUES)[number];

export const isHue = (value: string): value is Hue => (HUES as readonly string[]).includes(value);

/**
 * A hue for a free-text value (a lead source, a channel), the same one
 * wherever and whenever that value is drawn. Red and grey are left out: red
 * reads as trouble and grey as nothing.
 * ponytail: a string hash over seven hues, so two values can share one; a
 * stored per-option colour replaces it once options carry a hue.
 */
export function hueFor(value: string): Hue {
  const open = ["blue", "teal", "purple", "orange", "pink", "green", "yellow"] as const;
  let hash = 0;
  for (const char of value.trim().toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return open[hash % open.length]!;
}

/**
 * What a chart measures (Dorian: "it will add another dimension
 * of colors if each chart also had their own palette"). Each family wears one
 * hue of the categorical chart set wherever it is drawn, so the colour follows
 * the thing and never its place in a chart: the pipeline keeps the indigo
 * accent, the leads are teal, outreach (calls and touches) orange, meetings
 * pink, the AI's figures yellow, email blue and partners purple. Green is left
 * to a win and red to a loss.
 *
 * `data-viz="leads"` on a card points its `--viz-focus` (the main mark of every
 * chart inside it) at that hue; `--viz-leads` names it outright, for a series
 * that is another family's than its card's. The hues are in globals.css, each
 * pairing that shares a chart run through the dataviz validator.
 */
export const VIZ_FAMILIES = ["pipeline", "leads", "outreach", "meetings", "ai", "emails", "partners"] as const;

export type VizFamily = (typeof VIZ_FAMILIES)[number];
