import { listPages } from "@/lib/pages/pages";
import { menuHref, waitingMenus } from "@/lib/pages/menus";
import { waitingTests } from "@/lib/pages/tests";
import { MENU_WORDS, PAGE_TEST_WORDS } from "@/lib/pages/words";
import type { OutwardSource, WaitingItem } from "../types";

/**
 * `<page id>:test` is an ask to start an A/B test or make a variant the page; `menu:<domain id>` and `menu:own`, a
 * menu. An agent never decides.
 */
export const pageSource: OutwardSource = {
  kind: "page",
  async waiting(dbx, viewer) {
    const views = await listPages(dbx, { state: "waiting" });
    const pages: WaitingItem[] = views
      .filter((v) => v.ask)
      .map((v) => ({
        kind: "page" as const,
        id: v.page.id,
        title: v.page.name,
        detail: v.live ? `Live now: version ${v.live.number}` : "Not live yet",
        href: `/pages/${v.page.id}`,
        asks: `Publish version ${v.ask!.number}`,
        askedBy: v.ask!.askedBy ? { id: v.ask!.askedBy, name: v.ask!.askedByName ?? "An agent", agent: v.ask!.askedByAgent } : null,
        askedAt: v.ask!.askedAt,
        askedFor: null,
        note: v.ask!.note,
        where: v.address.replace(/^https?:\/\//, ""),
        decide: viewer.kind !== "agent",
      }));
    const tests: WaitingItem[] = (await waitingTests(dbx)).map((t) => ({
      kind: "page" as const,
      id: `${t.page.id}:test`,
      title: t.page.name,
      detail: t.test.askedAction === "start" ? "Its A/B test, as a draft" : "Its A/B test, running",
      href: `/pages/${t.page.id}#test`,
      asks: t.test.askedAction === "start" ? PAGE_TEST_WORDS.waitingAsks.start : PAGE_TEST_WORDS.waitingAsks.promote(t.test.askedLetter ?? ""),
      askedBy: t.test.askedBy ? { id: t.test.askedBy, name: t.askerName ?? "An agent", agent: t.askerAgent } : null,
      askedAt: t.test.askedAt!,
      askedFor: null,
      note: t.test.askNote,
      where: t.address.replace(/^https?:\/\//, ""),
      decide: viewer.kind !== "agent",
    }));
    const menus: WaitingItem[] = (await waitingMenus(dbx)).map((m) => ({
      kind: "page" as const,
      id: `menu:${m.menu.domainId ?? "own"}`,
      title: m.host ? `The menu on ${m.host}` : "The menu on your pages' own address",
      detail: `${m.menu.askedItems?.length ?? 0} ${m.menu.askedItems?.length === 1 ? "item" : "items"}`,
      href: menuHref(m.menu.domainId),
      asks: MENU_WORDS.waitingAsks,
      askedBy: m.menu.askedBy ? { id: m.menu.askedBy, name: m.askerName ?? "An agent", agent: m.askerAgent } : null,
      askedAt: m.menu.askedAt!,
      askedFor: null,
      note: m.menu.askNote,
      where: m.host ?? "your pages' own address",
      decide: viewer.kind !== "agent",
    }));
    return [...pages, ...tests, ...menus].sort((a, b) => a.askedAt.getTime() - b.askedAt.getTime());
  },
};
