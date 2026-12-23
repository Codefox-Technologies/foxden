import type { Metadata } from "next";
import { and, eq, isNull } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { SequenceAction } from "@/components/outbound/SequenceControls";
import { SequenceEditor } from "@/components/outbound/SequenceEditor";
import { HEAD } from "@/lib/brand/head";
import { canManage, requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { outreachMailboxes, users } from "@/lib/db/schema";
import { checkSequence } from "@/lib/outbound/check";
import { sequenceWithVersions, workingVersion } from "@/lib/outbound/sequences";
import { archiveSequenceAction, discardSequenceDraftAction, duplicateSequenceAction, publishSequenceAction, saveSequenceAction, startSequenceAction } from "../../actions";

export const metadata: Metadata = { title: "Edit sequence" };
export const dynamic = "force-dynamic";

/**
 * A sequence's editor (DESIGN 12.5): its draft (or, for a started sequence with none, its live version, which becomes a
 * draft on the first save), the mailboxes it may send from, a sample person to preview the emails as, and what the
 * server checks before it starts, with the version print Start and Publish send.
 */
export default async function EditSequencePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const db = getDb();
  const s = await sequenceWithVersions(db, id);
  if (!s) notFound();
  if (s.sequence.state === "archived") redirect(`/outreach/${id}`);
  const version = workingVersion(s)!;
  const [boxes, check] = await Promise.all([
    db
      .select({ id: outreachMailboxes.id, address: outreachMailboxes.address, state: outreachMailboxes.state, signature: outreachMailboxes.signature, owner: users.name })
      .from(outreachMailboxes)
      .innerJoin(users, eq(users.id, outreachMailboxes.ownerId))
      .where(and(isNull(outreachMailboxes.removedAt)))
      .orderBy(outreachMailboxes.address),
    checkSequence(db, version.definition),
  ]);
  const first = boxes.find((b) => version.definition.mailbox_ids.includes(b.id)) ?? boxes[0];
  const sender = first?.owner ?? user.name ?? "You";
  const manage = user.kind !== "agent" && canManage(user);
  const waiting = s.draft?.state === "waiting";
  return (
    <SequenceEditor
      key={`${version.id}:${version.revision}`}
      id={id}
      initial={{
        settings: { name: s.sequence.name, description: s.sequence.description, dailyNew: s.sequence.dailyNew, ruleEntries: s.sequence.ruleEntries, timeZone: s.sequence.timeZone },
        definition: version.definition,
        revision: version.revision,
      }}
      started={s.live !== null}
      waiting={waiting}
      hasDraft={s.draft !== null}
      manage={manage}
      mailboxes={boxes.map((b) => ({ id: b.id, address: b.address, owner: b.owner ?? "A member", sending: b.state === "active" }))}
      person={{
        to: "Dev Malhotra",
        from: first ? `${sender} <${first.address}>` : "No mailbox chosen yet",
        signature: first?.signature ?? "",
        stopUrl: `${process.env.BASE_URL ?? ""}/stop/sample`,
        values: {
          first_name: "Dev",
          last_name: "Malhotra",
          company: "Ostrander Freight",
          title: "Head of operations",
          reason: "Ostrander Freight announced a new depot in Dayton",
          line: "Congratulations on the Dayton depot.",
          sender_first_name: sender.split(" ")[0] ?? sender,
          sender_name: sender,
          booking_link: null,
          source_line: null,
        },
      }}
      check={{ blocking: check.blocking.map((p) => p.sentence), advice: check.advice.map((p) => p.sentence), fingerprint: version.fingerprint }}
      notices={
        waiting ? (
          <Alert tone="warning" title="This waits for a person">
            It was asked for through a tool and waits for a person who can manage {HEAD.place}. A change you save sends the ask back to a draft: what a person lets go is what was asked.
          </Alert>
        ) : undefined
      }
      controls={
        s.live ? undefined : (
          <>
            <SequenceAction act="duplicate" id={id} name={s.sequence.name} run={duplicateSequenceAction} />
            {manage ? <SequenceAction act="archive" id={id} name={s.sequence.name} run={archiveSequenceAction} /> : null}
          </>
        )
      }
      save={saveSequenceAction}
      start={startSequenceAction.bind(null, id)}
      publish={publishSequenceAction.bind(null, id)}
      discard={discardSequenceDraftAction}
    />
  );
}
