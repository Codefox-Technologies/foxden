/**
 * Help's first line (den canon v9, 7.8; gate G3): what the screen in front of
 * you shows, written only from what it shows, and never the same words on two
 * screens. The form screens share one route shape, so a form's id is folded
 * out before matching; the longest route wins.
 */
const ABOUT: [route: string, about: string][] = [
  ["/forms", "Every form in this workspace, newest change first: its status, the published version, how many responses it has collected, and a way into each of its screens. Start a new form here, from blank, a template, a JSON file or a prompt."],
  ["/forms/:id/build", "The form's builder: its pages and fields in the outline, the form as a respondent will see it in the middle, and the selected field, page or theme in the inspector. Changes save as you make them; publishing makes them live as a new version."],
  ["/forms/:id/logic", "The form's rules: when a condition on the answers holds, which page to jump to, what to show or hide and what to set. Test them against sample answers before you publish."],
  ["/forms/:id/responses", "The responses this form has collected, newest first, with suspected spam and deleted responses on their own tabs. Search and filter them, open one to read it, or export them as CSV."],
  ["/forms/:id/responses/:response", "One response: every answer as it was submitted, its revisions, where it was delivered, and the details it was sent with."],
  ["/forms/:id/summary", "What the answers add up to: how many responded and finished, how long they took, where people stopped, and a chart for every question in the form's own order."],
  ["/forms/:id/share", "How respondents reach this form: its public link and QR code, the snippet to embed it in a site, who may embed it, a password, spam protection and the invitations sent to named recipients."],
  ["/forms/:id/destinations", "Where this form's responses are delivered as they arrive: email notifications, webhooks and other services, each with its recent deliveries and a way to send a test."],
  ["/forms/:id/versions", "Every version of this form that was published, newest first. A published version never changes, so a response always shows the questions it was given."],
  ["/activity", "Everything that happened on this instance, newest first: what operators changed, what respondents submitted and what the system delivered, filtered by kind."],
  ["/settings", "This instance's settings, for the people who can manage Pampas: the link to Foxden Admin, the fonts forms can use, the organisation's name and contact, AI usage and the API keys."],
];

function routeOf(pathname: string): string {
  return pathname
    .replace(/^\/forms\/[^/]+\/responses\/[^/]+/, "/forms/:id/responses/:response")
    .replace(/^\/forms\/[^/]+(?=\/)/, "/forms/:id");
}

export function helpFor(pathname: string): string {
  const route = routeOf(pathname);
  let best: [string, string] | undefined;
  for (const entry of ABOUT) {
    if ((route === entry[0] || route.startsWith(`${entry[0]}/`)) && (!best || entry[0].length > best[0].length)) best = entry;
  }
  return best?.[1] ?? "This page of Pampas Forms.";
}

/** For the test: every route's words, so two screens can never share them. */
export const HELP_ROUTES: readonly (readonly [string, string])[] = ABOUT;
