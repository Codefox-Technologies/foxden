import { bootstrapFirstAdmin, hasAnyUser } from "@/lib/password-accounts";
import { guard, readForm, refuse, signInAfterSet } from "@/lib/password-routes";
import { arcticSetupTokenOk } from "@/lib/setup-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * First run: create the admin account. Refused (`closed`) the moment any
 * account exists; `bootstrapFirstAdmin` serializes two simultaneous first
 * sign-ups so exactly one becomes the admin.
 *
 * It opens only with the setup link's token (`arcticSetupTokenOk`, `lib/setup-token.ts`), so a stranger who reaches
 * a fresh box first cannot claim it. A wrong token is never echoed back, and once an account exists the answer is
 * `closed` whatever was sent.
 */
export async function POST(req: Request) {
  const refused = guard(req, { bucket: "setup", max: 10, back: "/signin" });
  if (refused) return refused;
  const fields = await readForm(req);
  if (!arcticSetupTokenOk(fields.token)) {
    return refuse(req, "/signin", (await hasAnyUser()) ? "closed" : "setup_token");
  }
  // The token is right, so it may ride the way back to the form; a refusal about the details keeps the link usable.
  const back = fields.token ? `/signin?setup=${encodeURIComponent(fields.token)}` : "/signin";
  if ((fields.password ?? "") !== (fields.confirm ?? "")) {
    return refuse(req, back, "mismatch", { email: fields.email, name: fields.name });
  }
  const result = await bootstrapFirstAdmin({
    email: fields.email ?? "",
    name: fields.name ?? null,
    password: fields.password ?? "",
  });
  if (!result.ok) return refuse(req, back, result.error, { email: fields.email, name: fields.name });
  return signInAfterSet(req, result.user.email, fields.password ?? "");
}
