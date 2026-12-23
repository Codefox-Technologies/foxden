import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import type { Via } from "@/lib/outward/hold";
import type { PersonStop, PersonSubject } from "../types";
import { ERASE_COPY, PERSON_COPY } from "./copy";
import { readReceived } from "./erase";
import { personAreas } from "./find";
import { subjectKey, subjectOf, type SubjectInput } from "./subject";

/**
 * The stops an area declares in its `person.stops`: each its own act, never held, writing its own entry. One
 * `compliance.person_stopped` names which, with the contacts by id and the subject by its key.
 */

export const allStops = (): PersonStop[] => personAreas().flatMap((a) => [...(a.person.stops ?? [])]);

export const stopKeys = (): string[] => allStops().map((s) => s.key);

export async function stopsFor(dbx: DbOrTx, s: PersonSubject): Promise<PersonStop[]> {
  const all = allStops();
  const applies = await Promise.all(all.map((stop) => stop.applies(dbx, s)));
  return all.filter((_, i) => applies[i]);
}

export const readStops = (raw: unknown): string[] | { error: string } => {
  const keys = stopKeys();
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  if (!list.length || list.some((k) => typeof k !== "string" || !keys.includes(k))) return { error: `Name the stops: ${keys.join(", ")}, or all.` };
  return [...new Set(list as string[])];
};

export async function stopPerson(db: Db, by: User, input: SubjectInput, asked: readonly string[] | "all", opts: { via: Via; received?: unknown }): Promise<Refused | { stopped: string[] }> {
  if (!canManage(by)) return { error: PERSON_COPY.refuse };
  const received = readReceived(opts.received);
  if (received && typeof received === "object") return received;
  const subject = await subjectOf(db, input);
  const applies = await stopsFor(db, subject);
  const stops = asked === "all" ? applies : applies.filter((s) => asked.includes(s.key));
  if (!stops.length) return { error: ERASE_COPY.nothingToStop };
  for (const stop of stops) {
    const r = await stop.run(db, by, subject, { via: opts.via, email: input.email });
    if (r && "error" in r) return r;
  }
  await writeAudit(db, {
    actor: { type: "user", id: by.id },
    action: "compliance.person_stopped",
    targetType: "person",
    meta: { contact_ids: subject.contactIds.join(",") || null, subject_key: subjectKey(input.email), stops: stops.map((s) => s.key).join(","), received: received ?? null, via: opts.via },
  });
  return { stopped: stops.map((s) => s.key) };
}

export const stopsWords = (keys: readonly string[]): string => {
  const done = new Map(allStops().map((s) => [s.key, s.done]));
  const w = keys.map((k) => done.get(k) ?? k);
  return w.length <= 1 ? (w[0] ?? "") : `${w.slice(0, -1).join(", ")} and ${w.at(-1)}`;
};
