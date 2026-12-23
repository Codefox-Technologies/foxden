import { codefoxCallback } from "@/lib/auth/kit";
import { principalForCodefox } from "@/lib/auth/sso";

export async function GET(req: Request) {
  return codefoxCallback(req, async (claims) => {
    const found = await principalForCodefox(claims);
    return typeof found === "string" ? { id: found, email: claims.email, passwordHash: null } : found;
  });
}
