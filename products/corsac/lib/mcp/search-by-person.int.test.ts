import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import type { ApiKeyRow } from "@/lib/api/keys";

/**
 * Only among the documents the caller could already open: a match must never say that somebody else's private
 * document exists.
 */

const { db } = await import("@/lib/db/client");
const { documents, recipients, users } = await import("@/lib/db/schema");
const { newId } = await import("@/lib/ids");
const { corsacToolset } = await import("./tools");

const search = corsacToolset.find((tool) => tool.def.name === "search_documents")!.handler;
const made: string[] = [];
const people: string[] = [];
const WHO = `Ada Harbour ${newId("rcp")}`;
const ADDRESS = `ada.${newId("rcp").toLowerCase()}@harbour.test`;

async function person(role: "admin" | "member"): Promise<string> {
  const id = newId("usr");
  await db.insert(users).values({ id, email: `${id}@codefox.ai`, name: id, role, kind: "person" });
  people.push(id);
  return id;
}

async function sentTo(title: string, ownerId: string, visibility: "private" | "admins" | "org"): Promise<string> {
  const id = newId("doc");
  await db.insert(documents).values({ id, kind: "document", title, ownerId, visibility, sentAt: new Date() });
  await db.insert(recipients).values({ id: newId("rcp"), documentId: id, name: WHO, email: ADDRESS, role: "signer", orderIndex: 1 });
  made.push(id);
  return id;
}

async function found(as: string, query: string): Promise<{ ids: string[]; total: number; text: string }> {
  const result = await search({ id: "key_test", label: "test", createdBy: as } as ApiKeyRow, { query });
  const text = result.content.map((part) => ("text" in part ? part.text : "")).join("\n");
  const body = JSON.parse((result.content[0] as { text: string }).text) as { documents: { id: string }[]; total: number };
  return { ids: body.documents.map((d) => d.id).filter((id) => made.includes(id)), total: body.total, text };
}

let owner: string;
let member: string;
let manager: string;
let mine: string;
let managersOnly: string;
let everyones: string;

beforeAll(async () => {
  owner = await person("member");
  member = await person("member");
  manager = await person("admin");
  mine = await sentTo("Private settlement", owner, "private");
  managersOnly = await sentTo("Managers' retainer", owner, "admins");
  everyones = await sentTo("Open engagement letter", owner, "org");
});

afterAll(async () => {
  await db.delete(documents).where(inArray(documents.id, made));
  await db.delete(users).where(inArray(users.id, people));
});

describe("search_documents by a recipient", () => {
  it("finds what a person was asked to sign, by name and by address, and says who matched", async () => {
    const byName = await found(owner, WHO.toUpperCase());
    expect(byName.ids.sort()).toEqual([mine, managersOnly, everyones].sort());
    expect(byName.text).toContain(ADDRESS);
    expect((await found(owner, ADDRESS.slice(0, 20))).ids.sort()).toEqual([mine, managersOnly, everyones].sort());
  });

  it("finds for a colleague only what they could already open, and counts no other", async () => {
    const asMember = await found(member, WHO);
    expect(asMember.ids).toEqual([everyones]);
    expect(asMember.total).toBe(1);
    expect(asMember.text).not.toContain("Private settlement");
    expect(asMember.text).not.toContain("Managers' retainer");
    const asManager = await found(manager, ADDRESS);
    expect(asManager.ids.sort()).toEqual([managersOnly, everyones].sort());
    expect(asManager.total).toBe(2);
  });

  it("treats a wildcard as a letter", async () => {
    expect((await found(owner, "%")).ids).toEqual([]);
  });
});
