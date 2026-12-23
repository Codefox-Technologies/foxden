import { suiteLink } from "@codefox/shared/env/suite.ts";
import { filesLinkPurpose } from "@codefox/shared/storage/library-apps.ts";
import { DOOR_HOLDS_MAX, type DoorHolds, type DoorHoldsAnswer, type DoorOpen, type DoorOpenAnswer } from "@codefox/shared/suite/client-door-messages.ts";
import { and, asc, eq, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms, recipients, responses } from "@/lib/db/schema";
import { recipientLinkFor } from "./service";
import { deriveRecipientToken } from "./tokens";

/**
 * The forms sent to somebody at a client by name and not filled in yet, for the client door Library keeps. Library has
 * seen a code reach the address. The way in is the personal link their invitation carries, with every rule it has: a
 * form that asks for a code still asks. Somebody added but never sent the form is not shown it, since nobody sent it.
 */

/** The one secret Library and this app share: the one its files are kept there with. */
export const libraryDoorSecret = (): string | null => suiteLink(filesLinkPurpose("pampas"), "pampas", process.env, "library")?.secret ?? null;

const toFill = (email: string, id?: string) =>
  db
    .select({ id: recipients.id, title: forms.name, status: recipients.status, settings: forms.settings, allowedOrigins: forms.allowedOrigins })
    .from(recipients)
    .innerJoin(forms, eq(forms.id, recipients.formId))
    .where(
      and(
        sql`lower(${recipients.email}) = ${email}`,
        ne(recipients.status, "created"), ne(recipients.status, "submitted"), ne(recipients.status, "expired"),
        isNull(recipients.deletedAt),
        or(isNull(recipients.expiresAt), gt(recipients.expiresAt, new Date())),
        eq(forms.status, "published"),
        isNotNull(forms.publishedVersionId),
        sql`not exists (select 1 from ${responses} where ${responses.recipientId} = ${recipients.id} and ${responses.status} in ('submitted', 'edited') and ${responses.deletedAt} is null)`,
        ...(id ? [eq(recipients.id, id)] : []),
      ),
    )
    .orderBy(asc(recipients.createdAt), asc(recipients.id))
    .limit(DOOR_HOLDS_MAX);

export async function heldForClient({ email }: DoorHolds): Promise<DoorHoldsAnswer> {
  const rows = await toFill(email);
  return { waiting: rows.map((r) => ({ id: r.id, title: r.title.slice(0, 500) || "A form", detail: r.status === "started" ? "Started, not sent" : null, act: "fill" as const })), shared: [] };
}

export async function openForClient(ask: DoorOpen): Promise<DoorOpenAnswer> {
  const [row] = ask.what === "waiting" ? await toFill(ask.email, ask.id) : [];
  return row ? { state: "open", url: recipientLinkFor(row, deriveRecipientToken(row.id)) } : { state: "gone" };
}
