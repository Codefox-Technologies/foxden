/** The client door's two mails, and telling the other apps somebody was shut out. One whose reason has gone (somebody shut out since, a code used or expired) is not sent. */
import { and, eq, isNull } from "drizzle-orm";
import { shareSettings } from "@/lib/config/env";
import { doorPeople, shareCodes } from "@/lib/db/schema";
import { isDoorApp, tellEnded } from "@/lib/door/apps";
import { doorAddress, letInAs } from "@/lib/door/people";
import { doorCodeMail, doorInviteMail, sendMail, type Mail } from "@/lib/outsiders/email";
import { openFromMail } from "@/lib/outsiders/secrets";
import { organisationName } from "@/lib/rooms/rooms";
import type { DeliveryHandlers, DeliveryJob } from "../jobs";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export function doorHandlers(opts: { apiUrl?: string } = {}): DeliveryHandlers {
  const send = (mail: Mail, jobId: string) => sendMail(mail, { apiUrl: opts.apiUrl, idempotencyKey: jobId });

  const invite: DeliveryJob = async (payload, { db, job }) => {
    const [person] = await db.select().from(doorPeople).where(and(eq(doorPeople.id, str(payload.personId)), eq(doorPeople.organisationId, str(payload.organisationId)), isNull(doorPeople.shutOutAt)));
    if (!person) return;
    await send(doorInviteMail({ to: person.email, name: person.name, by: person.letInBy, organisation: await organisationName(db, person.organisationId), link: doorAddress() }), job.id);
  };

  const code: DeliveryJob = async (payload, { db, job }) => {
    const organisationId = str(payload.organisationId);
    const [row] = await db.select().from(shareCodes).where(and(eq(shareCodes.id, str(payload.codeId)), eq(shareCodes.organisationId, organisationId), eq(shareCodes.door, true)));
    if (!row || row.usedAt || row.expiresAt <= new Date() || !(await letInAs(db, row.email, organisationId)).length) return;
    let value: string;
    try {
      value = openFromMail(str(payload.sealed));
    } catch {
      console.error("[deliver] door: a sealed code did not open (the app's secret changed?), so it is not sent");
      return;
    }
    await send(doorCodeMail({ to: row.email, code: value, organisation: await organisationName(db, organisationId), minutes: Math.round(shareSettings().codeTtlMs / 60_000) }), job.id);
  };

  // Not told once they are let in again for that client: the end is no longer so.
  const ended: DeliveryJob = async (payload, { db }) => {
    const [app, email, companyId] = [str(payload.app), str(payload.email), str(payload.companyId)];
    if (!isDoorApp(app) || (await letInAs(db, email, str(payload.organisationId))).some((p) => p.companyId === companyId)) return;
    await tellEnded(app, { email, companyId });
  };

  return { jobs: { "library.deliver.door.ended": ended, "library.deliver.email.door-invite": invite, "library.deliver.email.door-code": code }, periodic: [] };
}

export const { jobs, periodic } = doorHandlers();
