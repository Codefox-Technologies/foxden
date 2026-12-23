import type { LintIssue } from "@codefox/shared/email/lint.ts";

/**
 * `fix` (a save refuses it) is what protects the reader or the sender: active content, a disguised link, hidden text,
 * a clipped body, no unsubscribe link. `advice` never blocks: the customer's own choice of words, and what is not
 * filled in yet.
 */

export interface Finding {
  rule: string;
  level: "fix" | "advice";
  sentence: string;
  blockId?: string;
  where?: string;
}

const FIX = new Set([
  "html.active",
  "html.external-css",
  "html.size",
  "html.image-alt",
  "html.image-src",
  "html.link",
  "html.link-mismatch",
  "html.hidden",
  "html.doctype",
  "html.lang",
  "html.title",
  "text.missing",
  "subject.empty",
  "subject.control",
  "headers.unsubscribe",
  "headers.one-click",
  "headers.control",
  "footer.unsubscribe",
  "document",
]);

/** Read block by block; the rest are about the whole. */
const LOCAL = new Set(["html.active", "html.image-alt", "html.image-src", "html.link", "html.link-text", "html.link-mismatch", "copy.scored-phrase", "style.em-dash"]);
const isLocal = (i: LintIssue) => LOCAL.has(i.rule) || (i.rule === "html.hidden" && i.detail === "invisible characters");

export const levelOf = (rule: string): Finding["level"] => (FIX.has(rule) ? "fix" : "advice");

export function sentenceFor(issue: LintIssue): string {
  const d = issue.detail;
  switch (issue.rule) {
    case "html.active":
      return "This has something mail must not carry (a script, a form or an event handler). Take it out.";
    case "html.external-css":
      return "This loads a stylesheet from elsewhere, which mail clients refuse.";
    case "html.size":
      return `This email is too long (${d.split(";")[0]}). Gmail cuts off mail this size, the unsubscribe link with it: shorten it or split it in two.`;
    case "html.image-alt":
      return "Describe this image in its alt text, for readers who never see the picture.";
    case "html.image-src":
      return "This image's address is not https, so many mail apps will not show it. Upload the picture, or use an https address.";
    case "html.link":
      return d.startsWith("a link shortener")
        ? `This link goes through a link shortener (${d.slice(d.indexOf(":") + 2)}). Filters distrust them: use the page's own address.`
        : d.startsWith("an IP address")
          ? "This link goes to a bare IP address. Filters distrust them: use the site's name."
          : "This link must start with https://, mailto: or tel:.";
    case "html.link-mismatch":
      return `The words of this link show one address and it opens another (${d}). Make the words match where it goes, or use plain words.`;
    case "html.link-text":
      return `${d.split(" says")[0]} says nothing about where the link goes. Name the page instead.`;
    case "html.hidden":
      return d === "invisible characters" ? "This has invisible characters in it. Retype the words around them." : "This email hides text from its reader. Only the preview line may be hidden.";
    case "html.image-only":
      return "This email is mostly pictures. Filters distrust mail with few words, and a reader with images off sees almost nothing.";
    case "copy.scored-phrase":
      return `${d} is a phrase spam filters score. Say it another way if you can.`;
    case "style.em-dash":
      return "This has a long dash, which the suite's own house style avoids. Keep it if it is yours.";
    case "subject.empty":
      return "The email needs a subject.";
    case "subject.control":
      return "The subject has a line break in it. Keep it on one line.";
    case "subject.long":
      return "The subject is long: inboxes cut it off. Say the point first.";
    case "subject.shout":
      return "The subject is mostly capitals, which reads as shouting and scores as spam.";
    case "subject.punctuation":
      return "The subject repeats or ends on an exclamation mark, which filters score.";
    case "subject.fake-reply":
      return "The subject starts like a reply or a forward when it is neither.";
    default:
      return `${issue.rule}: ${d}.`;
  }
}

export interface FindingInputs {
  whole: readonly LintIssue[];
  byBlock: ReadonlyMap<string, readonly LintIssue[]>;
  footer: readonly LintIssue[];
  /** A template has none. */
  subjectGiven: boolean;
  labels: ReadonlyMap<string, string>;
  unsubscribeKept: boolean;
  addressSet: boolean;
  preheaderSet: boolean;
  empty: boolean;
}

const key = (i: LintIssue) => `${i.rule}\u0000${i.detail}`;

export function findingsFrom(f: FindingInputs): Finding[] {
  const out: Finding[] = [];
  const seen = new Set<string>();
  const add = (finding: Finding) => {
    const k = `${finding.rule}\u0000${finding.sentence}\u0000${finding.blockId ?? finding.where ?? ""}`;
    if (!seen.has(k)) out.push(finding), seen.add(k);
  };
  const placed = new Set<string>();
  for (const [blockId, issues] of f.byBlock) {
    for (const issue of issues.filter(isLocal)) {
      placed.add(key(issue));
      add({ rule: issue.rule, level: levelOf(issue.rule), sentence: sentenceFor(issue), blockId, where: f.labels.get(blockId) });
    }
  }
  for (const issue of f.footer.filter(isLocal)) {
    placed.add(key(issue));
    add({ rule: issue.rule, level: levelOf(issue.rule), sentence: sentenceFor(issue), where: "Footer" });
  }
  for (const issue of f.whole) {
    if (issue.rule.startsWith("subject.") && !f.subjectGiven) continue;
    if (isLocal(issue) && placed.has(key(issue))) continue;
    // A scored phrase found in the whole but in no block is in the subject (or the preview line).
    const where = isLocal(issue) ? (f.subjectGiven ? "Subject or preview line" : "Preview line") : issue.rule.startsWith("subject.") ? "Subject" : undefined;
    add({ rule: issue.rule, level: levelOf(issue.rule), sentence: sentenceFor(issue), ...(where ? { where } : {}) });
  }
  if (!f.unsubscribeKept) add({ rule: "footer.unsubscribe", level: "fix", sentence: "The unsubscribe link is missing from the footer. Every email carries one.", where: "Footer" });
  if (!f.addressSet) {
    add({ rule: "address.missing", level: "advice", sentence: "Add your company's postal address in Settings, Sending: the law in many places asks marketing mail to carry one in its footer.", where: "Footer" });
  }
  if (!f.preheaderSet) add({ rule: "preheader.missing", level: "advice", sentence: "No preview line: inboxes will show the first words of the email instead. Add one in the email's settings." });
  if (f.empty) add({ rule: "email.empty", level: "advice", sentence: "This email has nothing in it yet. Add a block from the list." });
  return [...out.filter((x) => x.level === "fix"), ...out.filter((x) => x.level === "advice")];
}

export const mustFix = (findings: readonly Finding[]): Finding[] => findings.filter((f) => f.level === "fix");
