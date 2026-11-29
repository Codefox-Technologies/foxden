import { orgIdForDomain } from "@codefox/shared/tenancy/domains.ts";
import { randomId } from "@codefox/shared/ids/index.ts";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { organisations, pages, spaceMembers, spaces, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { ensureDefaultSpaceTypes } from "@/lib/spaces/types";
import { seedKind } from "./space-types";

export interface Seeded {
  organisationId: string;
  userId: string;
  spaceId: string;
  pageId: string;
}

/**
 * A fresh organisation with one admin, a team space they manage and a doc page in it: where most
 * integration tests start. Every id and domain is new, so tests never collide and nothing needs
 * resetting between them.
 */
export async function seedDocPage(db: DbOrTx = getDb()): Promise<Seeded> {
  const domain = `${randomId(10).toLowerCase().replace(/[^a-z0-9]/g, "x")}.test`;
  const organisationId = orgIdForDomain(domain);
  const userId = newId("usr");
  const spaceId = newId("spc");
  const pageId = newId("pge");
  await db.insert(organisations).values({ id: organisationId, domain, name: "Test org" });
  await db.insert(users).values({ id: userId, organisationId, email: `admin@${domain}`, name: "Test Admin", role: "admin" });
  await ensureDefaultSpaceTypes(db, organisationId);
  await db.insert(spaces).values({ id: spaceId, organisationId, ...(await seedKind(organisationId, "team", db)), slug: "team", name: "Team", visibility: "org", createdBy: userId, createdChannel: "editor" });
  await db.insert(spaceMembers).values({ organisationId, spaceId, userId, spaceRight: "manage" });
  await db.insert(pages).values({ id: pageId, organisationId, spaceId, sortKey: "a0", kind: "doc", title: "Test page" });
  return { organisationId, userId, spaceId, pageId };
}
