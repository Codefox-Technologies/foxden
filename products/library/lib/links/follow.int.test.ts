/**
 * Following a `[[link]]` (`follow.ts`, §7.3): a click opens the page the link names, found as the index
 * finds it, and a page the person cannot read is answered exactly as a missing one (§7.5).
 */
import { describe, expect, it } from "vitest";
import { renamePage, trashPage } from "@/lib/pages/write";
import { seedOrg, seedPerson, seedSpace } from "@/lib/test/shell-factories";
import { followLink } from "./follow";
import { db, page } from "./test-fixtures";

describe("following a [[link]]", () => {
  it("opens the page it names: by title or alias, any case, in its own space or the one it names, with a heading", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org, { role: "admin" });
    const team = await seedSpace(org, { name: "Sales", visibility: "org", members: [[ada.id, "manage"]] });
    const legal = await seedSpace(org, { name: "Legal", visibility: "org", members: [[ada.id, "manage"]] });
    const prices = await page(ada, team.id, "Price book");
    const nda = await page(ada, legal.id, "Mutual NDA");
    const from = await page(ada, team.id, "Proposal");
    await renamePage(db(), ada, prices, "Rate card");
    expect(await followLink(db(), ada, from, "price BOOK#Discounts")).toEqual({ page: prices, anchor: "discounts" });
    // A section's anchor written either way lands on it (lib/doc/anchors.ts).
    expect(await followLink(db(), ada, from, "Rate card#Volume & term discounts")).toEqual({ page: prices, anchor: "volume-term-discounts" });
    expect(await followLink(db(), ada, from, "Rate card#volume-term-discounts")).toEqual({ page: prices, anchor: "volume-term-discounts" });
    expect(await followLink(db(), ada, from, "Rate card")).toEqual({ page: prices });
    expect(await followLink(db(), ada, from, `${legal.slug}:Mutual NDA`)).toEqual({ page: nda });
    // Only where the link says: a title in another space is not this one's.
    // To someone who may write where it would be, a missing page comes with the space to write it in.
    expect(await followLink(db(), ada, from, "Mutual NDA")).toEqual({ missing: "Mutual NDA", writeIn: team.id });
    await trashPage(db(), ada, nda);
    expect(await followLink(db(), ada, from, `${legal.slug}:Mutual NDA`)).toEqual({ missing: "Mutual NDA", writeIn: legal.id });
  });

  it("answers a page the person cannot read as missing, and a linking page they cannot read as nothing", async () => {
    const org = await seedOrg();
    const ada = await seedPerson(org, { role: "admin" });
    const mia = await seedPerson(org);
    const team = await seedSpace(org, { name: "Sales", visibility: "org", members: [[ada.id, "manage"]] });
    const secret = await seedSpace(org, { name: "Secret", visibility: "private", members: [[ada.id, "manage"]] });
    const salaries = await page(ada, secret.id, "Salaries");
    const from = await page(ada, team.id, "Proposal");
    const hidden = await page(ada, secret.id, "Hidden");
    expect(await followLink(db(), ada, from, `${secret.slug}:Salaries`)).toEqual({ page: salaries });
    expect(await followLink(db(), mia, from, `${secret.slug}:Salaries`)).toEqual({ missing: "Salaries" });
    expect(await followLink(db(), mia, from, `${secret.slug}:Not there`)).toEqual({ missing: "Not there" });
    // A reader of the linking page's space is offered nowhere to write a missing page; its editor is.
    expect(await followLink(db(), mia, from, "Not written")).toEqual({ missing: "Not written" });
    expect(await followLink(db(), ada, from, "Not written")).toEqual({ missing: "Not written", writeIn: team.id });
    expect(await followLink(db(), mia, hidden, "Salaries")).toBeNull();
  });
});
