import type { MemberStatus, Role } from "@codefox/shared/access";

export type StaffUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: MemberStatus;
};

/**
 * A staff user as the `foxden` gateway's per-call token resolves them (`lib/mcp/suite-auth.ts`), carrying which
 * credential it was for the MCP audit rail.
 */
export type KeyActor = StaffUser & {
  /**
   * Which credential this is, for the MCP audit rail (`lib/mcp/directives.ts`): `SUITE_GATEWAY_KEY_ID` for the
   * suite gateway's per-call token. Never shown to a tool's caller.
   */
  keyId: string;
};
