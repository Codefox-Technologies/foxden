/**
 * Which of Corsac's settings the public playground cannot make work (pure, so the
 * client rail can take it). Sharing is private to each person there, people arrive by
 * signing in, and webhooks call out to nobody (lib/playground.ts). Where a page stays,
 * it says `SWITCHED_OFF_ON_PLAYGROUND` rather than show a control that refuses.
 */
export const PLAYGROUND_HIDDEN_SETTINGS: readonly string[] = ["/settings/sharing", "/settings/people", "/settings/webhooks"];

/** The settings rows the playground draws: everything but what it hides. */
export function withoutPlaygroundSettings<T extends { href: string }>(items: readonly T[], sandbox: boolean): T[] {
  return sandbox ? items.filter((i) => !PLAYGROUND_HIDDEN_SETTINGS.includes(i.href)) : [...items];
}

/** The one line the Sharing page says on the playground. */
export const PLAYGROUND_SHARING_LINE = "Private to you here: every document and template stays yours alone.";
