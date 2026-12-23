/**
 * No imports, so validating a change set doesn't pull the portal's database pool into its bundle.
 * contract.ts re-exports it.
 */
export const CLIENT_ACTIONS = ["comment", "upload", "approve", "request",
  // Following a record and being told about it (status changes, new messages).
  "follow"] as const;
export type ClientAction = (typeof CLIENT_ACTIONS)[number];
