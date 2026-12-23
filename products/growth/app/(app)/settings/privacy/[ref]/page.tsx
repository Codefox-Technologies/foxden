import type { Metadata } from "next";
import { FromApp } from "@/packages/brand/react/OtherApp";
import { buttonClass } from "@/packages/brand/react/controls";
import { SettingsSection } from "@/components/settings/Section";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { ReadOnlyNote } from "@/packages/brand/react/Notice";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { InLink } from "@/components/results/revenue/InLink";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { requirePageUser } from "@/lib/auth/require";
import { detailsOf, ERASE_COPY, kindWords, PERSON_ACTION_WORDS, PERSON_COPY } from "@/lib/compliance/people/copy";
import { fennecManaged } from "@/lib/compliance/people/erase";
import { waitingEraseAsks } from "@/lib/compliance/people/erase-asks";
import { exportSection, mayReadPeople } from "@/lib/compliance/people/export";
import { findPerson, whatGoes, type PersonSection } from "@/lib/compliance/people/find";
import { namesForRows } from "@/lib/compliance/people/names";
import { stopsFor } from "@/lib/compliance/people/stops";
import { readSubjectRef, subjectKeysOf, subjectOf } from "@/lib/compliance/people/subject";
import type { PersonSubject } from "@/lib/compliance/types";
import { getDb } from "@/lib/db/client";
import { erasePersonAction, findPersonAction, stopPersonAction } from "../person-actions";
import { FindPerson } from "../FindPerson";
import { PersonActions } from "./PersonActions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "A person's data" };

/** Rows a section shows on the page; the export holds every one. */
const SHOWN = 50;

async function Rows({ section, subject }: { section: PersonSection; subject: PersonSubject }) {
  const rows: Array<Record<string, unknown>> = [];
  let cursor: string | null = null;
  do {
    const page = await exportSection(getDb(), subject, section.area, cursor, SHOWN - rows.length);
    if (!page) break;
    rows.push(...page.rows);
    cursor = page.next;
  } while (cursor && rows.length < SHOWN);
  const count = section.found?.count ?? 0;
  const names = await namesForRows(getDb(), rows);
  return (
    <div className="growth-stack-tight">
      <Table embedded caption={section.name} stack layout="fixed">
        <THead>
          <Tr>
            <Th width={200}>What</Th>
            <Th width={150}>When</Th>
            <Th>Details</Th>
          </Tr>
        </THead>
        <TBody>
          {rows.map((r, i) => (
            <Tr key={i}>
              <Td>{kindWords(String(r.kind))}</Td>
              <Td label="When">{typeof r.at === "string" ? <LocalTime at={r.at} format="date" /> : "Not dated"}</Td>
              <Td label="Details">{detailsOf(r, undefined, names)}</Td>
            </Tr>
          ))}
        </TBody>
      </Table>
      {count > rows.length ? <p className="growth-muted">{`The first ${rows.length} of ${count}. Export holds every one.`}</p> : null}
    </div>
  );
}

/** The page's address carries a sealed reference that expires in an hour, never the person's email address. */
export default async function PersonPage({ params }: { params: Promise<{ ref: string }> }) {
  const user = await requirePageUser();
  if (!mayReadPeople(user) || user.kind === "agent") {
    return (
      <SettingsFrame user={user} current="privacy" title={PERSON_COPY.title}>
        <SettingsSection id="person" titleHidden title={PERSON_COPY.title}>
          <ReadOnlyNote title={PERSON_COPY.title}>{PERSON_COPY.refuse}</ReadOnlyNote>
        </SettingsSection>
      </SettingsFrame>
    );
  }
  const { ref } = await params;
  const input = readSubjectRef(ref);
  if (!input) {
    return (
      <SettingsFrame user={user} current="privacy" title={PERSON_COPY.title}>
        <SettingsSection id="person" titleHidden title={PERSON_COPY.title} description={PERSON_COPY.expired}>
          <FindPerson find={findPersonAction} />
        </SettingsSection>
      </SettingsFrame>
    );
  }
  const db = getDb();
  const subject = await subjectOf(db, input);
  const record = await findPerson(db, subject, input.email);
  const held = record.sections.filter((s) => s.found);
  const keys = new Set(subjectKeysOf(input.email));
  const [stops, left, asks] = await Promise.all([stopsFor(db, subject), fennecManaged(db, subject.contactIds), waitingEraseAsks(db).then((all) => all.filter((a) => a.subjectKey && keys.has(a.subjectKey)))]);
  return (
    <SettingsFrame user={user} current="privacy" title={PERSON_COPY.title}>
      <SettingsSection
        id="person"
        title={input.email}
        description={PERSON_COPY.recordBlurb}
        actions={
          <a className={buttonClass({ variant: "secondary", size: "sm" })} href={`/settings/privacy/${ref}/export`} download>
            {PERSON_COPY.export}
          </a>
        }
      >
        <div className="growth-stack-tight">
          {subject.mailboxes.length > 1 ? <p className="growth-muted">{`Matched as one mailbox: ${subject.mailboxes.join(", ")}`}</p> : null}
          {subject.handles.length ? <p className="growth-muted">{`Handles: ${subject.handles.join(", ")}`}</p> : null}
          {record.before ? (
            <p>
              {`${PERSON_COPY.handledBefore(PERSON_ACTION_WORDS[record.before.action] ?? "handled")}, `}
              <LocalTime at={record.before.at.toISOString()} format="date" />.
            </p>
          ) : null}
          <p className="growth-muted">{PERSON_COPY.exportLine}</p>
          <ul className="growth-stack-tight">
            {record.sections.map((s) =>
              s.found ? (
                <li key={s.area}>
                  <strong>{s.name}</strong>
                  {`: ${PERSON_COPY.count(s.found.count)}`}
                  {s.found.from ? (
                    <>
                      {", "}
                      <LocalTime at={s.found.from.toISOString()} format="date" />
                      {s.found.to && s.found.to.getTime() !== s.found.from.getTime() ? (
                        <>
                          {" to "}
                          <LocalTime at={s.found.to.toISOString()} format="date" />
                        </>
                      ) : null}
                    </>
                  ) : null}
                </li>
              ) : (
                <li key={s.area} className="growth-muted">
                  {PERSON_COPY.nothingIn(s.name)}
                </li>
              ),
            )}
          </ul>
          <p className="growth-muted">
            <InLink href="/settings/privacy#person">Find someone else</InLink>
          </p>
        </div>
      </SettingsSection>
      {held.map((s) => (
        <SettingsSection key={s.area} id={`person-${s.area}`} title={s.name} description={s.found!.title}>
          <Rows section={s} subject={subject} />
        </SettingsSection>
      ))}
      <SettingsSection id="outside" title={PERSON_COPY.outsideTitle} description={PERSON_COPY.outsideBlurb}>
        {record.outside.length ? (
          <ul className="growth-stack-tight">
            {record.outside.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : (
          <p className="growth-muted">{PERSON_COPY.outsideNone}</p>
        )}
      </SettingsSection>
      <SettingsSection id="erase" title={ERASE_COPY.title} description={ERASE_COPY.blurb}>
        <div className="growth-stack">
          {asks.length ? <p>{`${ERASE_COPY.askTitle}: ${asks.map((a) => `asked by ${a.askedByName ?? "someone"}`).join("; ")}. Erase below releases it.`}</p> : null}
          {left.map((l) => (
            <p key={l.name}>
              {ERASE_COPY.fennecLeft(l.name)} {l.url ? <FromApp app="fennec" href={l.url}>Open in Customers</FromApp> : null}
            </p>
          ))}
          <PersonActions
            stops={stops.map((s) => ({ key: s.key, label: s.label }))}
            stop={stopPersonAction.bind(null, ref)}
            erase={erasePersonAction.bind(null, ref, record.fingerprint)}
            goes={whatGoes(record.sections).map((s) => `${s.name} (${PERSON_COPY.count(s.count)})`).join(", ") || PERSON_COPY.outsideNone}
            stays={[ERASE_COPY.stays, ...(record.sections.some((s) => s.area === "paid" && s.found) ? [ERASE_COPY.platforms] : []), ...record.outside]}
            today={new Date().toISOString().slice(0, 10)}
          />
        </div>
      </SettingsSection>
    </SettingsFrame>
  );
}
