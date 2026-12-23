/** Pure, so the bundle editor imports it as is. */
export const BUNDLE_CAPABILITY_TEXT: ReadonlyArray<{ cap: string; can: string; cannot: string }> = [
  { cap: "records.read", can: "See records", cannot: "see records" },
  { cap: "records.write", can: "Add and change records", cannot: "add or change records" },
  { cap: "records.archive", can: "Archive and restore records", cannot: "archive or restore records" },
  { cap: "export", can: "Export views", cannot: "export views" },
  { cap: "config.propose", can: "Propose configuration changes", cannot: "propose configuration changes" },
  { cap: "boards.create", can: "Create boards", cannot: "create boards" },
];

/** What the bundle takes away (empty when its list is null: it narrows nothing). */
export function bundleCannot(capabilities: readonly string[] | null): string[] {
  if (!capabilities) return [];
  return BUNDLE_CAPABILITY_TEXT.filter((x) => !capabilities.includes(x.cap)).map((x) => x.cannot);
}
