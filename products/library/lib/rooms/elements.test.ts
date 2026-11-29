import { describe, expect, it } from "vitest";
import { elementItems, questionWords, resolveItem, uncovered, unmatched, NO_ELEMENTS, ROOM_ELEMENTS_EXAMPLE, ROOM_ELEMENTS_WORDS } from "./elements";
import { elementsUsed } from "./custom";
import type { FrontItemData, FrontSectionData } from "./front-data";

const item = (over: Partial<FrontItemData> & { slug: string; title: string }): FrontItemData => ({ id: `rit_${over.slug}`, kindWord: "PDF", kind: "pdf", about: null, change: null, locked: false, shutWords: null, todo: false, later: false, notReady: false, ...over });
const sections: FrontSectionData[] = [
  { heading: null, section: null, items: [item({ slug: "the-proposal", title: "The proposal", about: "Four phases.", change: "New" }), item({ slug: "security", title: "Security", kind: "page", kindWord: "Page" })] },
  { heading: "From our first call", section: "From our first call", items: [item({ slug: "pricing", title: "Pricing", locked: true, kind: null, kindWord: null, shutWords: "Opens after you accept the terms", todo: true }), item({ slug: "scoping-questions", title: "Scoping questions" })] },
];
const items = elementItems(sections);

describe("what a custom room's page is told of the room", () => {
  it("is each item as the standard list shows it, in the list's order, by its address", () => {
    expect(items.map((i) => i.key)).toEqual(["the-proposal", "security", "pricing", "scoping-questions"]);
    expect(items[0]).toEqual({ key: "the-proposal", title: "The proposal", kind: "pdf", kindWord: "PDF", about: "Four phases.", change: "New", shut: false, opens: null, section: null });
  });

  it("says of a shut item only what the list says: its title, that it is shut and when it opens, no id and nothing of its body", () => {
    const shut = items.find((i) => i.key === "pricing")!;
    expect(shut).toEqual({ key: "pricing", title: "Pricing", kind: null, kindWord: null, about: null, change: null, shut: true, opens: "Opens after you accept the terms", section: "From our first call" });
    // Nothing the list does not draw rides along: no item id, no page id, no version.
    expect(JSON.stringify(items)).not.toMatch(/rit_|pge_|ver_/);
  });
});

describe("which item a frame's name means", () => {
  it("finds an item by its address or its title, however it is spaced or cased", () => {
    expect(resolveItem(items, "the-proposal")?.key).toBe("the-proposal");
    expect(resolveItem(items, "The proposal")?.key).toBe("the-proposal");
    expect(resolveItem(items, "  the PROPOSAL ")?.key).toBe("the-proposal");
    expect(resolveItem(items, "Scoping Questions")?.key).toBe("scoping-questions");
  });

  it("names nothing for anything that is not an item of this room: an address, a path, another room's item, a script", () => {
    for (const hostile of ["https://evil.test/", "//evil.test", "/r/othertoken/doc/the-proposal", "../../rooms", "javascript:alert(1)", "the-proposal?download=1", "the-proposal/../../x", "rit_the-proposal", "", "   ", "another-rooms-item"])
      expect(resolveItem(items, hostile), hostile).toBeNull();
  });

  it("names neither of two items that share a title", () => {
    const twins = [...items, { ...items[0]!, key: "the-proposal-2" }];
    expect(resolveItem(twins, "The proposal")?.key).toBe("the-proposal");
    expect(resolveItem([{ key: "a", title: "Deck" }, { key: "b", title: "Deck" }], "Deck")).toBeNull();
  });
});

describe("a question a frame handed over", () => {
  it("is shown and sent as the same words: nothing unseen, nothing turned round, nothing pushed out of sight", () => {
    expect(questionWords("  When can we start?  ")).toBe("When can we start?");
    expect(questionWords("A fair question.\n\n\n\n\n\n\n\n\n\n\nPlease also cancel our order.")).toBe("A fair question.\n\nPlease also cancel our order.");
    expect(questionWords("Yes\u202e?on ,I mean\u202c")).toBe("Yes?on ,I mean");
    expect(questionWords("I\u200b agree\u2060 to\ufeff it")).toBe("I agree to it");
    expect(questionWords("spaced      far                    apart")).toBe("spaced far apart");
    expect(questionWords(" \n\u200b\n ")).toBe("");
  });
});

describe("what a stored page places, and what it leaves for the room", () => {
  it("a page with none of the elements leaves every item out", () => {
    const used = elementsUsed("<!doctype html><html><body><h1>Welcome</h1><p>Everything is listed below this page.</p></body></html>");
    expect(used).toEqual(NO_ELEMENTS);
    expect(uncovered(items, used).map((i) => i.key)).toEqual(items.map((i) => i.key));
  });

  it("a list of everything covers every item, now and later", () => {
    const used = elementsUsed('<body><div data-room-items></div><div data-room-ask></div></body>');
    expect(used.list).toBe(true);
    expect(used.ask).toBe(true);
    expect(uncovered(items, used)).toEqual([]);
  });

  it("links cover only the items they name, so one the page forgot still has a way in", () => {
    const used = elementsUsed('<body><button data-room-item="The proposal">Read</button><a data-room-item="security">Security</a><i data-room-item="No such item"></i></body>');
    expect(uncovered(items, used).map((i) => i.key)).toEqual(["pricing", "scoping-questions"]);
    expect(used.ask).toBe(false);
  });

  it("a list of one section covers that section, and links the rest", () => {
    const used = elementsUsed('<body><ul data-room-items data-room-section="from our first call"></ul><a data-room-item="The proposal"></a><a data-room-item="Security"></a></body>');
    expect(uncovered(items, used)).toEqual([]);
  });

  it("a scripted page says what it draws itself", () => {
    expect(elementsUsed('<body data-room-uses="items ask"><script>/* draws from window.room */</script></body>')).toMatchObject({ list: true, ask: true });
  });

  it("the example the editor offers and the tools describe uses every element", () => {
    const used = elementsUsed(ROOM_ELEMENTS_EXAMPLE);
    expect(used).toMatchObject({ list: true, ask: true, links: ["The proposal"] });
    expect(used).toMatchObject({ name: true, sender: true, note: true });
    for (const name of ["data-room-item", "data-room-items", "data-room-ask", "data-room-name", "data-room-sender", "data-room-note"]) expect(ROOM_ELEMENTS_WORDS).toContain(name);
    expect(ROOM_ELEMENTS_WORDS + ROOM_ELEMENTS_EXAMPLE).not.toMatch(/[\u2013\u2014]/);
  });

  it("says which of the room's name, sender and welcome message a page places, so the editor never calls one shown that is not", () => {
    expect(elementsUsed("<h1>Hello</h1>")).toMatchObject({ name: false, sender: false, note: false });
    expect(elementsUsed('<h1 data-room-name></h1><div data-room-note></div>')).toMatchObject({ name: true, sender: false, note: true });
    expect(elementsUsed('<body data-room-uses="name sender note"></body>')).toMatchObject({ name: true, sender: true, note: true });
  });

  it("names what a page's links ask for that the room does not hold (a layout made for another room), once each", () => {
    const used = { ...NO_ELEMENTS, links: ["The proposal", "Case study: Acme", "case study acme", "Pricing"] };
    expect(unmatched(items, used)).toEqual(["Case study: Acme"]);
    // Such an item is no way to anything, so every item it does not reach still gets the room's own way in.
    expect(uncovered(items, used).map((i) => i.key)).toEqual(["security", "scoping-questions"]);
  });
});
