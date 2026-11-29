/**
 * A whole mail from one description: the HTML and the text part together, so the two cannot disagree.
 *
 * Every product once wrote each mail twice, the HTML in one place and the text in another, and the copies
 * drifted: a reminder's way out was in one part and not the other, a footer in the HTML only. Here a mail is a
 * heading, a list of blocks, at most one button and a footer, and `composeEmail` draws both parts from it. The
 * layout is the suite's one shell (`email/shell.ts`); the words stay the product's.
 *
 * Everything passed in is plain text and is escaped here. The one way to hand over markup is the `html`
 * block, which names its own text beside it. A body with a lot of its own markup (Arctic's meeting recap,
 * Culpeo's reply thread) calls `emailShell` itself and writes its own text part.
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
  | { rows: ReadonlyArray<readonly [label: string, value: string, href?: string]> }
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
  if ("rows" in block) return emailRows(brand, block.rows);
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

/**
 * The HTML document and its text part. The text is the blocks in order, the button as "Label: address", then
 * the footer lines and the byline. The heading is not repeated in it: the subject already says it.
 */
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
