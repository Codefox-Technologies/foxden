import { expect, it } from "vitest";
import { actionItemsOf } from "./fennec-action-items";
import type { Meeting } from "./types";

const meeting = (over: Partial<Meeting>): Meeting =>
  ({
    id: "m_1",
    visibility: "org",
    summary: { tldr: "", decisions: [], topics: [], actionItems: [{ id: "ai_1", text: "Send the quote", owner: "Sam", ownerEmail: "Sam@Seller.test", done: true }] },
    ...over,
  }) as Meeting;
const store: Record<string, Meeting> = {
  m_org: meeting({ id: "m_org" }),
  m_private: meeting({ id: "m_private", visibility: "private" }),
  m_admins: meeting({ id: "m_admins", visibility: "admins" }),
  m_bare: meeting({ id: "m_bare", summary: undefined }),
};
const load = async (id: string) => store[id] ?? null;

it("answers Fennec only a meeting shared with the whole org that has notes", async () => {
  expect(await actionItemsOf(["m_org", "m_private", "m_admins", "m_bare", "m_missing"], load)).toEqual({
    meetings: [{ meetingId: "m_org", items: [{ text: "Send the quote", owner: "Sam", ownerEmail: "sam@seller.test", done: true, due: null }] }],
  });
});
