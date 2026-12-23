import type { MemberStatus, Role } from "@codefox/shared/access";

export type StaffUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: MemberStatus;
};

export type KeyActor = StaffUser & {
  /** For the audit rail. Never shown to a tool's caller. */
  keyId: string;
};
