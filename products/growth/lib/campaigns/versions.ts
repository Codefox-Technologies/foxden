import { and, eq, inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { DbOrTx } from "@/lib/db/client";
import { campaignVersions, type SubjectTest, type TestWhat, type Variant } from "@/lib/db/schema";
import { checkDocument, type EmailDocument } from "@/lib/design/document";
import { freezeConditions } from "@/lib/design/conditions-server";
import { senderOf } from "@/lib/mail/senders";
import type { Frozen } from "./freeze";

/**
 * Version A is the campaign itself. B's and C's documents live in `campaign_versions` while the campaign is a draft;
 * when the send starts every version is frozen whole.
 */

export interface FrozenVersion {
  key: "b" | "c";
  subject: string;
  sender: Frozen["sender"];
  document: EmailDocument;
}

/** An older test of two subjects reads as a subject test of two. */
export interface ReadTest extends SubjectTest {
  what: TestWhat;
  versions: 2 | 3;
}

export function readTest(raw: SubjectTest | null | undefined): ReadTest | null {
  if (!raw) return null;
  return { ...raw, what: raw.what ?? "subject", versions: raw.versions === 3 ? 3 : 2 };
}

export const otherKeys = (t: Pick<ReadTest, "versions">): Array<"b" | "c"> => (t.versions === 3 ? ["b", "c"] : ["b"]);

export async function getVersions(dbx: DbOrTx, campaignId: string): Promise<Partial<Record<"b" | "c", EmailDocument>>> {
  const rows = await dbx.select().from(campaignVersions).where(eq(campaignVersions.campaignId, campaignId));
  return Object.fromEntries(rows.map((r) => [r.version, r.document]));
}

export async function saveVersion(dbx: DbOrTx, by: { id: string }, campaignId: string, key: "b" | "c", document: EmailDocument): Promise<void> {
  await dbx
    .insert(campaignVersions)
    .values({ campaignId, version: key, document, updatedBy: by.id, updatedAt: new Date() })
    .onConflictDoUpdate({ target: [campaignVersions.campaignId, campaignVersions.version], set: { document, updatedBy: by.id, updatedAt: new Date() } });
}

export async function dropVersions(dbx: DbOrTx, campaignId: string, keys?: ReadonlyArray<"b" | "c">): Promise<void> {
  await dbx.delete(campaignVersions).where(keys ? and(eq(campaignVersions.campaignId, campaignId), inArray(campaignVersions.version, [...keys])) : eq(campaignVersions.campaignId, campaignId));
}

/** A test frozen before versions had only B's subject. */
export function versionOf(frozen: Pick<Frozen, "subject" | "sender" | "document" | "subjectTest" | "versions">, variant: Variant | null): { subject: string; sender: Frozen["sender"]; document: EmailDocument } {
  if (!variant || variant === "a" || !frozen.subjectTest) return { subject: frozen.subject, sender: frozen.sender, document: frozen.document };
  const made = frozen.versions?.find((v) => v.key === variant);
  if (made) return made;
  return { subject: variant === "b" ? frozen.subjectTest.subject : (frozen.subjectTest.c?.subject ?? frozen.subject), sender: frozen.sender, document: frozen.document };
}

const frozenSender = (s: NonNullable<Awaited<ReturnType<typeof senderOf>>>): Frozen["sender"] => ({ id: s.id, name: s.name, email: s.email, replyTo: s.replyTo, domainId: s.domainId, domain: s.domain });

export async function freezeVersions(dbx: DbOrTx, campaignId: string, test: ReadTest, a: Pick<Frozen, "subject" | "sender" | "document">, now: Date): Promise<Refused | FrozenVersion[]> {
  const docs = test.what === "body" ? await getVersions(dbx, campaignId) : {};
  const out: FrozenVersion[] = [];
  for (const key of otherKeys(test)) {
    if (test.what === "subject") {
      out.push({ key, subject: key === "b" ? test.subject : (test.c?.subject ?? ""), sender: a.sender, document: a.document });
    } else if (test.what === "sender") {
      const id = key === "b" ? test.b?.senderId : test.c?.senderId;
      const row = id ? await senderOf(dbx, id) : null;
      if (!row) return { error: `Choose who version ${key.toUpperCase()} comes from.` };
      out.push({ key, subject: a.subject, sender: frozenSender(row), document: a.document });
    } else {
      const read = checkDocument(docs[key] ?? a.document);
      if (!read.document) return { error: `Version ${key.toUpperCase()} cannot be read: open it in Write and save it again.` };
      out.push({ key, subject: a.subject, sender: a.sender, document: await freezeConditions(dbx, read.document, now) });
    }
  }
  return out;
}
