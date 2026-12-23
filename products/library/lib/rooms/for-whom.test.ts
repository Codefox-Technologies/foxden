import { expect, it } from "vitest";
import { resolveFor, type ForWhomContext } from "./for-whom-pick";

const ctx = (spaces: ForWhomContext["spaces"]): ForWhomContext => ({
  spaces,
  deals: [{ dealId: "dl_1", title: "Racking", companyId: "cmp_1", companyName: "Santini Tiles", spaceId: null }],
  presetNames: { deal: "Deal room", custom: "Room" } as ForWhomContext["presetNames"],
  fromSpaceId: "mine",
});
const mine = { id: "mine", name: "Personal", party: false, personal: true, fennecCompanyId: null };
const client = { id: "client", name: "Santini Tiles", party: true, personal: false, fennecCompanyId: "cmp_1" };

it("puts a deal's room in the client's space with its name filled, and never in a personal one unasked", () => {
  const pick = { kind: "deal", dealId: "dl_1" } as const;
  expect(resolveFor(pick, ctx([mine, client]))).toMatchObject({ spaceId: "client", name: "Santini Tiles Deal room", fennecDealId: "dl_1" });
  expect(resolveFor(pick, ctx([mine]))).toMatchObject({ spaceId: null, name: "Santini Tiles Deal room" });
});
