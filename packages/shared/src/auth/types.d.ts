/** Session/JWT augmentation; consumers include this file in their tsconfig. */
import type { OrgRole } from "../tenancy/domains.ts";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      orgId: string;
      role: OrgRole;
      email?: string | null;
      name?: string | null;
      image?: string | null;
    };
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    userId?: string;
    orgId?: string;
    role?: OrgRole;
  }
}

export {};
