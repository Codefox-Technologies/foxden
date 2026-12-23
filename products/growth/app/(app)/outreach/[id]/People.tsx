import NextLink from "next/link";
import { and, desc, eq, inArray, lt } from "drizzle-orm";
import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Avatar, Person } from "@/packages/brand/react/Avatar";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { buttonClass, Card } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TableEmpty, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { HEAD } from "@/lib/brand/head";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { contacts, enrolments, enrolmentSteps, users } from "@/lib/db/schema";
import { Accordion } from "@/packages/brand/react/Navigation";
import { EmailPreview } from "@/components/outbound/EmailPreview";
import { SendBackPeople } from "@/components/outbound/SendBackPeople";
import "@/components/outbound/outbound.css";
import { PersonRowActions } from "@/components/outbound/PersonRowActions";
import { BookingAfter } from "@/components/outbound/BookingAfter";
import { waitingNow } from "@/lib/outbound/enrol";
import { SUPPORT_WAITS } from "@/lib/outbound/engine/support";
import { BASIS_WORDS, CHANNEL_ROW_WORDS, ENGINE_WORDS, ENROL_WORDS, HELD_WORDS, STOP_REASON_WORDS, callOutcomeWords } from "@/lib/outbound/words";
import { formatDuration } from "@codefox/shared/format/index.ts";
import type { GrowthCallFacts } from "@codefox/shared/contracts/growth-cape.ts";
import { callNotesFor } from "@/lib/outbound/call-facts";
import { sequenceLatestCalls, type LatestCall } from "@/lib/outbound/contact-emails";
import { IN_DOUBT_DECIDES_MS } from "@/lib/outbound/engine/send";
import { pauseEnrolmentAction, recordOutcomeAction, releasePeopleAction, resumeEnrolmentAction, sendBackPeopleAction, sendInDoubtAgainAction, skipStepAction, stopEnrolmentAction } from "../actions";

function CallLine({ call, told }: { call: LatestCall | undefined; told: Map<string, GrowthCallFacts> }) {
  if (!call) return null;
  const facts = told.get(call.callId);
  return (
    <>
      <span className="growth-call-note growth-muted">{`${CHANNEL_ROW_WORDS.call}: ${callOutcomeWords(call.call)}${call.durationSec !== null ? `, ${formatDuration(call.durationSec)}` : ""}`}</span>
      {facts?.note ? (
        <span className="growth-call-note">
          <span className="fx-sr-only">{`${CHANNEL_ROW_WORDS.callerNote}: `}</span>
          {facts.note}
        </span>
      ) : facts?.noteHidden ? (
        <span className="growth-call-note growth-muted">{CHANNEL_ROW_WORDS.noteHiddenShort}</span>
      ) : null}
    </>
  );
}

const SHOW = ["all", "active", "waiting", "paused", "stopped", "finished"] as const;

/** Anyone may use them, and none is ever held. */
const DOORS = { recordOutcome: recordOutcomeAction, pause: pauseEnrolmentAction, resume: resumeEnrolmentAction, stop: stopEnrolmentAction };

export async function SequencePeople({ id, user, state }: { id: string; user: User; state: string | string[] | undefined }) {
  const show = SHOW.find((v) => v === state) ?? "all";
  const db = getDb();
  // Letting people in is a member's who can use Growth, never a tool's.
  const manage = user.kind !== "agent";
  const all = await db
    .select({ enrolment: enrolments, name: contacts.firstName, email: contacts.email, company: contacts.company, who: users.name })
    .from(enrolments)
    .leftJoin(contacts, eq(contacts.id, enrolments.contactId))
    .leftJoin(users, eq(users.id, enrolments.enteredBy))
    .where(eq(enrolments.sequenceId, id))
    .orderBy(desc(enrolments.createdAt))
    .limit(500);
  // Each as they would get their next email now, with the print of that: what a release here is bound to.
  const { people: waiting, batchPrint } = await waitingNow(db, id);
  // Emails the engine could not tell went: a person sends them again or skips them.
  const doubts = await db
    .select({ step: enrolmentSteps, name: contacts.firstName, email: contacts.email })
    .from(enrolmentSteps)
    .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
    .leftJoin(contacts, eq(contacts.id, enrolments.contactId))
    .where(and(eq(enrolments.sequenceId, id), eq(enrolmentSteps.state, "in_doubt"), lt(enrolmentSteps.inDoubtAt, new Date(Date.now() - IN_DOUBT_DECIDES_MS))))
    .limit(100);
  // Whose next email waits for support: Culpeo says support is talking to them, or did not answer.
  const withSupport = new Map(
    (
      await db
        .select({ id: enrolmentSteps.enrolmentId, why: enrolmentSteps.skipReason })
        .from(enrolmentSteps)
        .innerJoin(enrolments, eq(enrolments.id, enrolmentSteps.enrolmentId))
        .where(and(eq(enrolments.sequenceId, id), eq(enrolmentSteps.state, "due"), inArray(enrolmentSteps.skipReason, [...SUPPORT_WAITS])))
    ).map((r) => [r.id, r.why] as const),
  );
  // The people listed above to be let in are not said again in Everyone: Waiting still lists them.
  const above = new Set(waiting.map((r) => r.enrolment.id));
  const rows = show === "all" ? all.filter((r) => !above.has(r.enrolment.id)) : all.filter((r) => r.enrolment.state === show);
  const addedBy = new Set(all.map((r) => r.who ?? HEAD.place));
  const mixed = new Set(all.map((r) => `${r.enrolment.basis} ${r.enrolment.region}`)).size > 1;
  // The caller's note as Cape lets this reader see it.
  const calls = await sequenceLatestCalls(db, id);
  const notes = await callNotesFor(user.email, rows.flatMap((r) => {
    const c = calls.get(r.enrolment.id);
    return c ? [{ callId: c.callId, ref: r.enrolment.id, practice: c.practice }] : [];
  }));

  return (
    <div id="people" className="growth-seq-page">
        {doubts.length ? (
          <Card>
            <CardHeader title={doubts.length === 1 ? "1 email may not have gone" : `${doubts.length} emails may not have gone`} subtitle={ENGINE_WORDS.inDoubt} ruled />
            <CardBody>
              <ul className="growth-stack-tight">
                {doubts.map((d) => (
                  <li key={d.step.id} className="growth-inline">
                    <span>{d.name ?? d.email ?? "Someone"}</span>
                    {manage ? (
                      <ActionForm action={sendInDoubtAgainAction}>
                        <input type="hidden" name="sequence_id" value={id} />
                        <input type="hidden" name="step_id" value={d.step.id} />
                        <SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Sending">
                          Send it again
                        </SubmitButton>
                      </ActionForm>
                    ) : null}
                    <ActionForm action={skipStepAction}>
                      <input type="hidden" name="sequence_id" value={id} />
                      <input type="hidden" name="step_id" value={d.step.id} />
                      <SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Skipping">
                        Skip it
                      </SubmitButton>
                    </ActionForm>
                  </li>
                ))}
              </ul>
            </CardBody>
          </Card>
        ) : null}
        {waiting.length ? (
          <section className="growth-seq-col" aria-label={ENROL_WORDS.letIn(waiting.length)}>
            <SectionHead
              title={waiting.length === 1 ? "Waits to be let in" : "Wait to be let in"}
              count={waiting.length}
              actions={
                manage ? (
                  <div className="growth-head-actions">
                    <SendBackPeople sequenceId={id} people={waiting.map((r) => ({ id: r.enrolment.id, name: r.name }))} run={sendBackPeopleAction} />
                    <ActionForm action={releasePeopleAction}>
                      <input type="hidden" name="sequence_id" value={id} />
                      <input type="hidden" name="batch_print" value={batchPrint} />
                      {waiting.map((r) => (
                        <input key={r.enrolment.id} type="hidden" name="drew" value={r.enrolment.id} />
                      ))}
                      <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Letting them in">
                        {ENROL_WORDS.letIn(waiting.length)}
                      </SubmitButton>
                    </ActionForm>
                  </div>
                ) : undefined
              }
            />
            {manage ? (
              <p className="growth-muted">Each gets the email shown under their name. A change since this page drew leaves them waiting.</p>
            ) : (
              <ReadOnlyNote title="A person who can use the app lets them in">Nothing is sent before then.</ReadOnlyNote>
            )}
            <Accordion
              flush
              type="multiple"
              className="growth-people-wait"
              defaultValue={waiting[0] ? [waiting[0].enrolment.id] : []}
              aria-label="Waiting, each with their next email as it goes"
              items={waiting.map((r) => ({
                value: r.enrolment.id,
                title: (
                  <IdentCell
                    lead={<Avatar name={r.name} size="sm" />}
                    title={r.name}
                    sub={[r.email, `waits for ${HELD_WORDS[r.enrolment.heldBy as keyof typeof HELD_WORDS] ?? "a person"}`].filter(Boolean).join(", ")}
                  />
                ),
                content: (
                  <div className="growth-people-preview">
                    {r.next ? (
                      <EmailPreview
                        subject={r.next.subject}
                        body={r.next.body}
                        foot={r.next.foot}
                        caption={`As ${r.next.to} gets it`}
                        person={{ to: r.next.to, from: r.next.from, signature: r.next.signature, stopUrl: "", values: r.next.values }}
                      />
                    ) : (
                      <p className="growth-muted">No email step waits for them: their next step is done by hand.</p>
                    )}
                    <div className="growth-people-then">
                      {r.then.length ? <p className="growth-muted">Then {r.then.join(", then ")}.</p> : null}
                      {manage ? (
                        <ActionForm action={releasePeopleAction}>
                          <input type="hidden" name="sequence_id" value={id} />
                          <input type="hidden" name="one_id" value={r.enrolment.id} />
                          <input type="hidden" name="one_print" value={r.print} />
                          <SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Letting them in">
                            Let {r.name} in
                          </SubmitButton>
                        </ActionForm>
                      ) : null}
                    </div>
                  </div>
                ),
              }))}
            />
          </section>
        ) : null}
        <Table
          caption={all.length ? `People, ${all.length}` : "People"}
          captionVisible
          className="growth-people-table growth-line-commas"
          stack="line"
          layout="fixed"
          toolbar={
            <ToolbarBand label="Who to show" className="growth-people-show">
              <SegmentedLinks
                label="Show"
                size="sm"
                value={show}
                href={(v) => (v === "all" ? `/outreach/${id}#people` : `/outreach/${id}?state=${v}#people`)}
                options={[
                  { value: "all", label: "Everyone" },
                  { value: "active", label: "In it" },
                  { value: "waiting", label: "Waiting" },
                  { value: "paused", label: "Paused" },
                  { value: "stopped", label: "Stopped" },
                  { value: "finished", label: "Finished" },
                ]}
              />
            </ToolbarBand>
          }
        >
          <THead>
            <Tr>
              <Th>Person</Th>
              <Th width={300}>Where they stand</Th>
              {mixed ? <Th width={160}>Basis</Th> : null}
              {addedBy.size > 1 ? <Th width={180}>Added by</Th> : null}
              <Th width={56}>
                <span className="fx-sr-only">Actions</span>
              </Th>
            </Tr>
          </THead>
          <TBody>
            {rows.length === 0 ? (
              <TableEmpty columns={3 + (mixed ? 1 : 0) + (addedBy.size > 1 ? 1 : 0)} filtered={show !== "all"} title={show === "all" ? (above.size ? "Nobody else yet" : "Nobody yet") : "Nobody here"} hint={show === "all" ? (above.size ? "Everyone so far waits to be let in, above." : "Add people brings them in, once it runs.") : "Show everyone to see the rest."} />
            ) : (
              rows.map((r) => (
                <Tr key={r.enrolment.id}>
                  <Td>
                    <IdentCell lead={<Avatar name={r.name ?? r.enrolment.address ?? "Someone"} size="sm" />} title={r.enrolment.contactId ? <NextLink href={`/outreach/${id}?person=${r.enrolment.contactId}`} scroll={false}>{r.name ?? r.enrolment.address ?? "Someone"}</NextLink> : r.name ?? r.enrolment.address ?? "Someone"} titleText={r.name ?? r.enrolment.address ?? "Someone"} sub={r.email ?? r.enrolment.address ?? undefined} />
                  </Td>
                  <Td>
                    {/* One element, so the line under it stays in the value's column when the table stacks on a phone. */}
                    <div>
                      {r.enrolment.state === "waiting" ? `Waiting (${HELD_WORDS[r.enrolment.heldBy as keyof typeof HELD_WORDS] ?? "waiting"})` : r.enrolment.state === "active" ? "In it" : r.enrolment.state === "paused" ? "Paused" : r.enrolment.state === "finished" ? "Finished" : r.enrolment.sentBackBy ? "Sent back by a person" : r.enrolment.stopReason ? STOP_REASON_WORDS[r.enrolment.stopReason as keyof typeof STOP_REASON_WORDS] ?? "Stopped" : "Stopped"}
                      {r.enrolment.state === "stopped" && r.enrolment.booking && r.enrolment.booking.state !== "booked" ? (
                        <div>
                          <BookingAfter booking={r.enrolment.booking} />
                        </div>
                      ) : null}
                      {r.enrolment.state === "active" && withSupport.has(r.enrolment.id) ? <div className="growth-muted">{withSupport.get(r.enrolment.id)}</div> : null}
                      <CallLine call={calls.get(r.enrolment.id)} told={notes} />
                    </div>
                  </Td>
                  {mixed ? <Td label="Basis">{`${BASIS_WORDS[r.enrolment.basis] ?? r.enrolment.basis}, ${r.enrolment.region === "*" ? "everywhere" : r.enrolment.region}`}</Td> : null}
                  {addedBy.size > 1 ? (
                    <Td>
                      <Person name={r.who ?? HEAD.place} />
                    </Td>
                  ) : null}
                  <Td end>
                    {r.enrolment.state === "active" || r.enrolment.state === "paused" ? (
                      <PersonRowActions name={r.name ?? r.enrolment.address ?? "this person"} sequenceId={id} enrolmentId={r.enrolment.id} active={r.enrolment.state === "active"} doors={DOORS} />
                    ) : null}
                  </Td>
                </Tr>
              ))
            )}
          </TBody>
        </Table>
    </div>
  );
}
