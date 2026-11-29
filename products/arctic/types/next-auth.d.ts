import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      orgId: string;
      role: "admin" | "member";
    } & DefaultSession["user"];
    /** When this session signed in (ms). Absent on sessions minted before it existed. */
    authedAt?: number;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    userId?: string;
    orgId?: string;
    role?: "admin" | "member";
    authedAt?: number;
  }
}
