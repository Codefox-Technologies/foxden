import { acceptInvite } from "@/lib/password-accounts";
import { guard, readForm, refuse, signInAfterSet } from "@/lib/password-routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * An invitee chooses a password from their `/signin?invite=<token>` link. The
 * invitation's org and role become the account's; the link is spent in the
 * same transaction. A refusal goes back to the same link with a code, never
 * the address.
 */
export async function POST(req: Request) {
  const fields = await readForm(req);
  const token = fields.token ?? "";
  const back = `/signin?invite=${encodeURIComponent(token)}`;
  const refused = guard(req, { bucket: "invite", max: 20, back });
  if (refused) return refused;
  if ((fields.password ?? "") !== (fields.confirm ?? "")) {
    return refuse(req, back, "mismatch", { name: fields.name });
  }
  const result = await acceptInvite({ token, name: fields.name ?? null, password: fields.password ?? "" });
  if (!result.ok) return refuse(req, back, result.error, { name: fields.name });
  return signInAfterSet(req, result.user.email, fields.password ?? "");
}
