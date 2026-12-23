import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { PERSON_COPY } from "./copy";
import type { Json, PersonSubject } from "../types";
import { findPerson, personAreas, type PersonRecord } from "./find";
import { subjectKey, subjectOf, type SubjectInput } from "./subject";

/**
 * A person's file: one JSON document of everything the record shows, a page of rows at a time, streamed and never
 * stored. The activity entry names the contacts by id and the subject by its key, never the address.
 */

/** An agent of theirs through a tool. */
export const mayReadPeople = (by: Pick<User, "role" | "kind">): boolean => canManage(by);

export async function exportSection(dbx: DbOrTx, subject: PersonSubject, area: string, cursor: string | null, limit?: number): Promise<{ rows: ReadonlyArray<Record<string, Json>>; next: string | null } | null> {
  const found = personAreas().find((a) => a.area === area);
  return found ? found.person.export(dbx, subject, cursor, limit) : null;
}

export async function startPersonExport(db: Db, by: User, input: SubjectInput, opts: { via: "screen" | "tool" }): Promise<Refused | PersonRecord> {
  if (!mayReadPeople(by)) return { error: PERSON_COPY.refuse };
  const subject = await subjectOf(db, input);
  const record = await findPerson(db, subject, input.email);
  const held = record.sections.filter((s) => s.found);
  await writeAudit(db, {
    actor: { type: "user", id: by.id },
    action: "compliance.person_exported",
    targetType: "person",
    meta: { contact_ids: subject.contactIds.join(",") || null, subject_key: subjectKey(input.email), sections: held.length, rows: held.reduce((n, s) => n + (s.found?.count ?? 0), 0), via: opts.via },
  });
  return record;
}

export async function* personFile(dbx: DbOrTx, record: PersonRecord, byName: string, now: Date = new Date()): AsyncGenerator<string> {
  const j = (v: unknown) => JSON.stringify(v);
  yield `{"exported_at":${j(now.toISOString())},"by":${j(byName)},"subject":{"mailboxes":${j(record.subject.mailboxes)},"handles":${j(record.subject.handles)}},"sections":{`;
  let firstSection = true;
  for (const s of record.sections) {
    if (!s.found) continue;
    yield `${firstSection ? "" : ","}${j(s.area)}:{"title":${j(s.found.title)},"rows":[`;
    firstSection = false;
    let cursor: string | null = null;
    let firstRow = true;
    do {
      const page = await exportSection(dbx, record.subject, s.area, cursor);
      if (!page) break;
      for (const row of page.rows) {
        yield `${firstRow ? "" : ","}${j(row)}`;
        firstRow = false;
      }
      cursor = page.next;
    } while (cursor);
    yield "]}";
  }
  yield `},"outside":${j(record.outside)}}`;
}

export function personFileStream(dbx: DbOrTx, record: PersonRecord, byName: string): ReadableStream<Uint8Array> {
  const chunks = personFile(dbx, record, byName);
  const encoder = new TextEncoder();
  return new ReadableStream({
    async pull(controller) {
      const next = await chunks.next();
      if (next.done) controller.close();
      else controller.enqueue(encoder.encode(next.value));
    },
  });
}
