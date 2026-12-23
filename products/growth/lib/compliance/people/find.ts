import { createHash } from "node:crypto";
import { and, desc, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { auditEvents } from "@/lib/db/schema";
import { AREA_PERSON, type PersonArea } from "./areas";
import type { PersonData, PersonSubject } from "../types";
import { subjectKeysOf } from "./subject";

/**
 * A person's record: what every area in `AREA_PERSON` holds about the subject. The fingerprint is of the sections and
 * their counts, so an erase is refused when the record changed since it was drawn.
 */

export interface PersonSection {
  area: PersonArea;
  name: string;
  /** Null when it holds nothing of them. */
  found: { title: string; count: number; from: Date | null; to: Date | null; stays?: number } | null;
}

/** Less what an erase keeps (the person's noes). */
export const whatGoes = (sections: readonly PersonSection[]): Array<{ name: string; count: number }> =>
  sections.map((s) => ({ name: s.name, count: (s.found?.count ?? 0) - (s.found?.stays ?? 0) })).filter((s) => s.count > 0);

export interface PersonRecord {
  subject: PersonSubject;
  sections: PersonSection[];
  outside: string[];
  fingerprint: string;
  /** By its subject key, or null. */
  before: { at: Date; action: string } | null;
}

export function personAreas(): Array<{ area: PersonArea; name: string; person: PersonData }> {
  return (Object.keys(AREA_PERSON) as PersonArea[]).map((area) => ({ area, name: AREA_PERSON[area].name, person: AREA_PERSON[area].person }));
}

export const recordFingerprint = (sections: readonly PersonSection[]): string =>
  createHash("sha256")
    .update(sections.map((s) => `${s.area}:${s.found?.count ?? 0}`).join("|"))
    .digest("base64url")
    .slice(0, 22);

export const PERSON_ACTIONS = ["compliance.person_exported", "compliance.person_erased", "compliance.person_stopped", "compliance.erase_asked", "compliance.erase_sent_back"] as const;

/** Under any secret the app still reads. */
export async function handledBefore(dbx: DbOrTx, address: string): Promise<{ at: Date; action: string } | null> {
  const keys = subjectKeysOf(address);
  const [row] = await dbx
    .select({ at: auditEvents.at, action: auditEvents.action })
    .from(auditEvents)
    .where(and(inArray(auditEvents.action, [...PERSON_ACTIONS]), inArray(sql<string>`${auditEvents.meta}->>'subject_key'`, keys)))
    .orderBy(desc(auditEvents.at))
    .limit(1);
  return row ?? null;
}

export async function findPerson(dbx: DbOrTx, subject: PersonSubject, address: string): Promise<PersonRecord> {
  const areas = personAreas();
  const [found, outside, before] = await Promise.all([
    Promise.all(areas.map(async ({ area, name, person }) => ({ area, name, found: await person.find(dbx, subject) }))),
    Promise.all(areas.map(({ person }) => person.outside?.(dbx, subject) ?? Promise.resolve([]))),
    handledBefore(dbx, address),
  ]);
  return { subject, sections: found, outside: outside.flat(), fingerprint: recordFingerprint(found), before };
}
