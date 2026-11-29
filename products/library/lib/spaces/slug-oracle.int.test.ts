import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { audit, spaceSlugAliases, spaces } from "@/lib/db/schema";
import { backlinks } from "@/lib/links/queries";
import { writeDoc } from "@/lib/test/rooms";
import { seedOrg, seedPerson } from "@/lib/test/shell-factories";
import { getSpace } from "./access";
import { randomTail, saysWords, TAIL_ALPHABET, tailedSlug } from "./slug";
import { changeSpaceSlug, createSpace } from "./write";

/**
 * Security review: a slug that came back clean unless the organisation already held it told
 * a member that a private space they cannot read exists, and its name, by guessing (the creator lands
 * on `/s/<slug>`, and MCP `create_space` answers it). Every new team, company or client space's slug
 * now carries a random tail, so a taken name and a free one answer alike. The tail keeps addresses apart and is no
 * secret, so it is short: four characters of an alphabet with nothing that reads as something else.
 * A manager changing a space's address (0094) is held to the same rule, below.
 */
describe("space slugs", () => {
  it("do not tell a member whether a private space they cannot read has that name", async () => {
    const org = await seedOrg();
    const board = await seedPerson(org, { role: "admin" });
    const member = await seedPerson(org);
    await createSpace(getDb(), board, { name: "Project Falcon acquisition", kind: "team", visibility: "private" });

    const guessed = await createSpace(getDb(), member, { name: "Project Falcon acquisition", kind: "team", visibility: "private" });
    const control = await createSpace(getDb(), member, { name: "Project Heron acquisition", kind: "team", visibility: "private" });

    expect(guessed.slug).toMatch(/^project-falcon-acquisition-[a-z0-9]{4}$/);
    expect(control.slug).toMatch(/^project-heron-acquisition-[a-z0-9]{4}$/);
  });

  it("stay clean for an import, whose source's links name the slug", async () => {
    const org = await seedOrg();
    const admin = await seedPerson(org, { role: "admin" });
    const { slug } = await createSpace(getDb(), admin, { name: "Handbook", kind: "team", visibility: "org" }, { channel: "import" });
    expect(slug).toBe("handbook");
  });
});

describe("a tail", () => {
  it("is four lowercase characters, none that reads as another", () => {
    for (let i = 0; i < 200; i++) expect(randomTail()).toMatch(/^[abcdefghjkmnpqrstuvwxyz23456789]{4}$/);
    expect(TAIL_ALPHABET).not.toMatch(/[01ilo]/);
  });

  it("is drawn again when it lands on an address in use, so the answer keeps its shape", async () => {
    const org = await seedOrg();
    const maker = await seedPerson(org);
    const held = await createSpace(getDb(), maker, { name: "Atlas", kind: "team", visibility: "private" });
    const draws = [held.slug.slice("atlas-".length), "zzzz"];
    expect(await tailedSlug(getDb(), org.id, "atlas", () => draws.shift()!)).toBe("atlas-zzzz");
  });
});

describe("changing a space's address", () => {
  it("answers alike whether or not a private space the manager cannot read holds what they typed", async () => {
    const org = await seedOrg();
    const board = await seedPerson(org, { role: "admin" });
    const manager = await seedPerson(org);
    const hidden = await createSpace(getDb(), board, { name: "Project Falcon", kind: "team", visibility: "private" });
    // The private space also had an address before this one.
    await getDb().insert(spaceSlugAliases).values({ organisationId: org.id, slug: "falcon-old9", spaceId: hidden.id });
    const mine = await createSpace(getDb(), manager, { name: "Notes", kind: "team", visibility: "private" });
    const probe = async (words: string) => (await changeSpaceSlug(getDb(), manager, mine.id, words)).slug;

    // Its words, its whole address, its old address, and words nothing holds: each answer is the words and a tail.
    expect(await probe("Project Falcon")).toMatch(/^project-falcon-[a-z0-9]{4}$/);
    expect(await probe(hidden.slug)).toMatch(new RegExp(`^${hidden.slug}-[a-z0-9]{4}$`));
    expect(await probe("falcon-old9")).toMatch(/^falcon-old9-[a-z0-9]{4}$/);
    expect(await probe("Project Heron")).toMatch(/^project-heron-[a-z0-9]{4}$/);
    // Even a tail that lands on the private space's address is drawn again without a word.
    const draws = [hidden.slug.slice("project-falcon-".length), "qqqq"];
    expect((await changeSpaceSlug(getDb(), manager, mine.id, "project falcon", { tail: () => draws.shift()! })).slug).toBe("project-falcon-qqqq");
    // The manager still cannot open, find or name the private space, and it is where it was.
    expect(await getSpace(getDb(), manager, { slug: hidden.slug })).toBeNull();
    expect(await getSpace(getDb(), manager, { slug: "falcon-old9" })).toBeNull();
    expect((await getSpace(getDb(), board, { slug: hidden.slug }))!.id).toBe(hidden.id);
    expect((await getSpace(getDb(), board, { slug: "falcon-old9" }))!.id).toBe(hidden.id);
  });

  it("is its managers', keeps the old address opening it, and resolves links written against either", async () => {
    const org = await seedOrg();
    const manager = await seedPerson(org);
    const member = await seedPerson(org);
    const { id } = await createSpace(getDb(), manager, { name: "Handbook", kind: "team", visibility: "org" });
    await getDb().update(spaces).set({ slug: "handbook-gn0x4c" }).where(eq(spaces.id, id));
    const other = await createSpace(getDb(), manager, { name: "Planning", kind: "team", visibility: "org" });
    const target = await writeDoc(org, id, manager as never, "Holiday rota", "# Holiday rota");

    await expect(changeSpaceSlug(getDb(), member, id, "staff handbook")).rejects.toThrow(/Only the people managing this space/);
    await expect(changeSpaceSlug(getDb(), manager, id, "  !! ")).rejects.toThrow(/Give the address some words/);
    // The words it already says, with the tail it has, change nothing.
    expect(await changeSpaceSlug(getDb(), manager, id, "Handbook")).toEqual({ slug: "handbook-gn0x4c", changed: false });
    expect(saysWords("handbook-gn0x4c", "handbook")).toBe(true);
    expect(saysWords("handbook-k7p2", "handbook")).toBe(true);
    expect(saysWords("handbook-team", "handbook-team")).toBe(true);
    expect(saysWords("handbook-for-staff", "handbook")).toBe(false);

    const moved = await changeSpaceSlug(getDb(), manager, id, "Staff handbook");
    expect(moved).toMatchObject({ changed: true });
    expect(moved.slug).toMatch(/^staff-handbook-[a-z0-9]{4}$/);
    // Both addresses find it, and the view says the one it has now, so a screen asked by the old one moves on.
    expect((await getSpace(getDb(), member, { slug: moved.slug }))!.id).toBe(id);
    expect(await getSpace(getDb(), member, { slug: "handbook-gn0x4c" })).toMatchObject({ id, slug: moved.slug });
    // A link written against the old address after the change still lands on the page.
    const from = await writeDoc(org, other.id, manager as never, "Planner", "See [[handbook-gn0x4c:Holiday rota]].");
    expect((await backlinks(getDb(), member, target))!.map((b) => b.from.id)).toEqual([from]);
    // Its own old address, typed whole, comes back as it was, and the other becomes the old one.
    expect(await changeSpaceSlug(getDb(), manager, id, "handbook-gn0x4c")).toEqual({ slug: "handbook-gn0x4c", changed: true });
    expect((await getDb().select({ slug: spaceSlugAliases.slug }).from(spaceSlugAliases).where(eq(spaceSlugAliases.spaceId, id))).map((a) => a.slug)).toEqual([moved.slug]);
    expect((await getDb().select({ action: audit.action }).from(audit).where(eq(audit.subjectId, id))).filter((a) => a.action === "space.address").length).toBe(2);
  });
});
