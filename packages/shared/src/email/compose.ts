/**
 * Draws the HTML and the text part from one description, so the two cannot disagree. Everything passed in is plain
 * text and is escaped here; only the `html` block takes markup, with its own text beside it.
 */
import { escapeHtml } from "./html.ts";
import {
  bylineText,
  emailCode,
  emailHeading,
  emailList,
  emailNote,
  emailParagraphHtml,
  emailQuote,
  emailRows,
  emailShell,
  footerLineText,
  type EmailBrand,
  type EmailShellInput,
} from "./shell.ts";

export type EmailBlock =
  /** A paragraph. A line break in it is kept. */
  | string
  /** A code or a temporary password, in a block of its own. */
  | { code: string }
  /** Somebody else's words, set apart and kept as typed. */
  | { quote: string }
  /** Label and value pairs. A row with an address is a link in the HTML; a web address is also spelled out in the text. */
  | { rows: ReadonlyArray<readonly [label: string, value: string, href?: string]>; /** Long labels beside short figures (`emailRows`). */ wrap?: boolean }
  | { list: readonly string[] }
  /** A small heading over the blocks that follow. */
  | { heading: string }
  /** Small print. */
  | { note: string }
  /** A product's own block: trusted markup, and the same thing said in text. */
  | { html: string; text: string };

export interface ComposeInput extends Omit<EmailShellInput, "bodyHtml" | "footerHtml"> {
  body: readonly EmailBlock[];
}

function blockHtml(brand: EmailBrand, block: EmailBlock): string {
  if (typeof block === "string") return emailParagraphHtml(brand, escapeHtml(block).replace(/\r?\n/g, "<br>"));
  if ("code" in block) return emailCode(brand, block.code);
  if ("quote" in block) return emailQuote(brand, block.quote);
  if ("rows" in block) return emailRows(brand, block.rows, block.wrap);
  if ("list" in block) return emailList(brand, block.list);
  if ("heading" in block) return emailHeading(brand, block.heading);
  if ("note" in block) return emailNote(brand, block.note);
  return block.html;
}

function blockText(block: EmailBlock): string {
  if (typeof block === "string") return block;
  if ("code" in block) return block.code;
  if ("quote" in block) return block.quote.split(/\r?\n/).map((line) => `> ${line}`).join("\n");
  if ("rows" in block) {
    return block.rows
      .map(([label, value, href]) => `${label}: ${value}${href && /^https?:/i.test(href) && href !== value ? ` (${href})` : ""}`)
      .join("\n");
  }
  if ("list" in block) return block.list.map((item) => `- ${item}`).join("\n");
  if ("heading" in block) return block.heading;
  if ("note" in block) return block.note;
  return block.text;
}

/** The heading is not repeated in the text part: the subject already says it. */
export function composeEmail(input: ComposeInput): { html: string; text: string } {
  const { body, ...shell } = input;
  const html = emailShell({ ...shell, bodyHtml: body.map((block) => blockHtml(shell.brand, block)).join("\n              ") });
  const text = [
    ...body.map(blockText),
    ...(shell.action ? [`${shell.action.label}: ${shell.action.url}`] : []),
    ...(shell.footer?.length ? [shell.footer.map(footerLineText).join("\n")] : []),
    ...(shell.byline ? [bylineText(shell.byline)] : []),
  ]
    .filter((part) => part.trim())
    .join("\n\n");
  return { html, text: `${text}\n` };
}
