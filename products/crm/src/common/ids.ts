import { createIdFactory } from "@codefox/shared/ids";

/**
 * Prefixed, sortable-enough, URL-safe ids: `dl_9f2k...`.
 * Prefix makes ids self-describing in logs and payloads.
 */
export const newId: (prefix: string) => string = createIdFactory({ kind: "time-sortable" });
