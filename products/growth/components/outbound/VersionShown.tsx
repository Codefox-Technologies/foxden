import { Fragment } from "react";
import { eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { outreachMailboxes, users } from "@/lib/db/schema";
import { stepDays, type SequenceDefinition } from "@/lib/outbound/definition";
import { fillFields } from "@/lib/outbound/merge";
import { stepLine } from "@/lib/outbound/summary";
import { EmailPreview, type PreviewPerson } from "./EmailPreview";

export interface ShownMailbox {
  id: string;
  address: string;
  owner: string | null;
  signature: string;
}

/** A removed one is named by its id. */
export async function shownMailboxes(dbx: DbOrTx, def: SequenceDefinition): Promise<ShownMailbox[]> {
  if (!def.mailbox_ids.length) return [];
  const rows = await dbx
    .select({ id: outreachMailboxes.id, address: outreachMailboxes.address, owner: users.name, signature: outreachMailboxes.signature })
    .from(outreachMailboxes)
    .leftJoin(users, eq(users.id, outreachMailboxes.ownerId))
    .where(inArray(outreachMailboxes.id, def.mailbox_ids));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return def.mailbox_ids.map((id) => byId.get(id) ?? { id, address: id, owner: null, signature: "" });
}

function sampleFor(box: ShownMailbox | undefined): PreviewPerson {
  const sender = box?.owner ?? "The mailbox's owner";
  return {
    to: "Dev Malhotra, a sample person",
    from: box ? `${sender} <${box.address}>` : "No mailbox chosen",
    signature: box?.signature || sender,
    stopUrl: `${process.env.BASE_URL ?? ""}/stop/sample`,
    values: {
      first_name: "Dev",
      last_name: "Malhotra",
      company: "Ostrander Freight",
      title: "Head of operations",
      reason: null,
      line: null,
      sender_first_name: sender.split(" ")[0] ?? sender,
      sender_name: sender,
      booking_link: null,
      source_line: null,
    },
  };
}

/**
 * What the version print covers, drawn beside the release that is bound to it, with the settings the
 * release checks too. A person's own reason and line are theirs, filled at their release.
 */
export function VersionShown({ definition, mailboxes, settings }: { definition: SequenceDefinition; mailboxes: ShownMailbox[]; settings?: { dailyNew: number; ruleEntries: boolean } }) {
  const days = stepDays(definition);
  const person = sampleFor(mailboxes[0]);
  const track = definition.tracking;
  return (
    <div className="growth-stack">
      <ol className="growth-stack growth-outreach-shown" aria-label="Its steps">
        {definition.steps.map((step, i) => (
          <li key={step.id} className="growth-stack-tight">
            <b>{stepLine(step, days[i]!)}</b>
            {step.kind === "email" ? (
              <>
                <EmailPreview subject={step.thread === "new" ? step.subject : null} body={step.body} person={person} caption={step.variants?.length ? `Version A, as ${person.to} gets it` : undefined} />
                {(step.variants ?? []).map((v) => (
                  <EmailPreview key={v.key} subject={step.thread === "new" ? (v.subject ?? step.subject) : null} body={v.body} person={person} caption={`Version ${v.key.toUpperCase()}, as ${person.to} gets it`} />
                ))}
              </>
            ) : step.kind === "whatsapp" ? (
              // Culpeo sends it by itself: the approved template it names and each parameter as it is filled.
              <dl className="growth-outreach-preview-head" aria-label={`The WhatsApp message, as ${person.to} gets it`}>
                <dt>Template</dt>
                <dd>
                  {step.template.name} ({step.template.language})
                </dd>
                {Object.entries(step.variables)
                  .sort(([a], [b]) => Number(a) - Number(b))
                  .map(([key, value]) => (
                    <Fragment key={key}>
                      <dt>{`{{${key}}}`}</dt>
                      <dd>{fillFields(value, person.values).text || "Left empty"}</dd>
                    </Fragment>
                  ))}
              </dl>
            ) : null}
          </li>
        ))}
      </ol>
      <dl className="growth-outreach-preview-head">
        <dt>Sends from</dt>
        <dd>{mailboxes.length ? mailboxes.map((m) => (m.owner ? `${m.owner} <${m.address}>` : m.address)).join(", ") : "No mailbox chosen"}</dd>
        <dt>Counts</dt>
        <dd>{track.opens && track.clicks ? "Opens and clicks" : track.opens ? "Opens only" : track.clicks ? "Clicks only" : "Neither opens nor clicks: no tracking picture, no rewritten links"}</dd>
        {settings ? (
          <>
            <dt>New people a day</dt>
            <dd>{settings.dailyNew === 1 ? "At most 1 starts a day" : `At most ${settings.dailyNew} start a day`}</dd>
            <dt>Rules and journeys</dt>
            <dd>{settings.ruleEntries ? "May add people" : "Add nobody"}</dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}
