/** No server imports: the client rail uses it. Where a page stays, it says what is switched off. */
const PLAYGROUND_HIDDEN_SETTINGS: readonly string[] = ["/settings/people"];

export function withoutPlaygroundSettings<T extends { href: string }>(items: readonly T[], sandbox: boolean): T[] {
  return sandbox ? items.filter((i) => !PLAYGROUND_HIDDEN_SETTINGS.includes(i.href)) : [...items];
}
