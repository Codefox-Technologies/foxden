import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { DIRECTORY_COPY } from "@codefox/shared/access";
import { sql } from "drizzle-orm";
import { peopleChangeRefusalText } from "@/lib/access/people-from-admin";
import { createInvite } from "@/lib/auth/invite";
import { isRole, type Role } from "@/lib/auth/roles";
import { centralDirectoryConfig, env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { userInviteEmail } from "@/lib/email/templates";
import { enqueueJob } from "@/lib/jobs/service";
import { offOnPlayground, playgroundOn } from "@/lib/playground";

type InviteUserOutcome =
  | { ok: true; email: string; role: Role; url: string }
  | { ok: false; error: string };

/**
 * The caller has already checked that `admin` may manage Corsac.
 * The invite row and its email are one transaction. The raw token exists only in the URL inside the enqueued
 * message and in the returned `url` (shown once, for a mail-off instance); it is never logged.
 * The address is trimmed but never re-cased: it becomes the login identity. The duplicate check is
 * case-insensitive. An unrecognised role is `member`: a typo must not be able to mint a manager.
 */
export async function inviteUser(
  db: Db,
  admin: { id: string; name: string },
  emailRaw: string,
  roleRaw: string,
): Promise<InviteUserOutcome> {
  // With PEOPLE_MANAGED_BY=admin every People door here refuses.
  const managed = peopleChangeRefusalText();
  if (managed) return { ok: false, error: managed };
  const directory = centralDirectoryConfig();
  if (directory) return { ok: false, error: DIRECTORY_COPY.refusal(directory) };
  // The playground mails no invitation.
  if (playgroundOn()) return { ok: false, error: offOnPlayground("Inviting people") };
  const email = emailRaw.trim();
  if (!email) return { ok: false, error: "Enter an email address" };
  if (!isEmailAddress(email)) return { ok: false, error: "That does not look like an email address" };

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(sql`lower(${users.email}) = lower(${email})`)
    .limit(1);
  if (existing) return { ok: false, error: `${email} already has an account` };

  const role: Role = isRole(roleRaw) ? roleRaw : "member";
  const url = await db.transaction(async (tx) => {
    const raw = await createInvite(tx, admin.id, email, role);
    const link = `${env().BASE_URL}/invite/${raw}`;
    await enqueueJob(tx, "email.send", {
      ...userInviteEmail({
        to: email,
        url: link,
        invitedByName: admin.name,
      }),
    });
    return link;
  });
  return { ok: true, email, role, url };
}
