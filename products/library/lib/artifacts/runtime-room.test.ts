// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { runtimeScript } from "./runtime";

/**
 * A room's elements inside the frame (./runtime-room.ts; docs/artifacts.md, "Room elements"), run as the frame
 * runs them, in a document of its own. What is held here: the page is drawn from what the page around it said, as
 * text; it is told nothing by anyone else; and all it ever tells the page around it is an item's name or the
 * reader's words. It opens nothing and sends nothing itself.
 */
const ORIGIN = "https://library.test";

const ROOM = {
  name: "Kestrel College and Codefox",
  ask: { on: true, to: "Bastian", note: null },
  items: [
    { key: "the-proposal", title: "The proposal", kind: "pdf", kindWord: "PDF", about: "The four phases in full.", change: "New", shut: false, opens: null, section: null },
    { key: "pricing", title: 'Pricing <img src=x onerror="window.pwned=1">', kind: null, kindWord: null, about: null, change: null, shut: true, opens: "Opens after you accept the terms", section: "For your directors" },
  ],
};

interface Frame {
  window: Window & { room?: { items: unknown[]; open(ref: string): void; send(words: string): void } };
  posted: Array<Record<string, unknown>>;
  say(data: unknown, from?: { source?: unknown; origin?: string }): void;
}

function frame(body: string): Frame {
  document.body.innerHTML = "";
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  const win = iframe.contentWindow as unknown as Frame["window"];
  const posted: Frame["posted"] = [];
  const parent = { postMessage: (msg: Record<string, unknown>, origin: string) => origin === ORIGIN && posted.push(msg) };
  Object.defineProperty(win, "parent", { value: parent, configurable: true });
  win.document.open();
  win.document.write(`<!doctype html><html><head></head><body>${body}</body></html>`);
  win.document.close();
  (win as unknown as { eval(code: string): void }).eval(runtimeScript(ORIGIN));
  const say: Frame["say"] = (data, from = {}) => {
    const event = new (win as unknown as { MessageEvent: typeof MessageEvent }).MessageEvent("message", { data, origin: from.origin ?? ORIGIN });
    Object.defineProperty(event, "source", { value: "source" in from ? from.source : parent });
    win.dispatchEvent(event);
  };
  return { window: win, posted, say };
}

const click = (f: Frame, el: Element) => el.dispatchEvent(new (f.window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent("click", { bubbles: true, cancelable: true }));
const of = (f: Frame, type: string) => f.posted.filter((m) => m.type === type);

describe("a room's elements, in the frame", () => {
  let f: Frame;
  beforeEach(() => {
    f = frame(`
      <button id="cta" data-room-item="The proposal"><b>Read the proposal</b></button>
      <div id="list" data-room-items><p>Shown outside a room.</p></div>
      <ul id="cards" data-room-items data-room-section="For your directors"><template><li class="card"><b data-room-text="title"></b><i data-room-text="about"></i><small data-room-text="opens"></small></li></template></ul>
      <div id="ask" data-room-ask></div>
      <a id="out" href="https://example.test/">Out</a>`);
  });

  it("does nothing until the page around it says what the room holds, and hears nobody else", () => {
    click(f, f.window.document.getElementById("cta")!);
    expect(of(f, "library:open")).toEqual([]);
    expect(f.window.document.getElementById("list")!.textContent).toBe("Shown outside a room.");
    // Another window, or another origin, saying it is the room is not heard.
    f.say({ type: "library:room", room: ROOM }, { source: {} });
    f.say({ type: "library:room", room: ROOM }, { origin: "https://evil.test" });
    expect(f.window.room).toBeUndefined();
    expect(f.window.document.querySelectorAll(".room-item")).toHaveLength(0);
  });

  it("fills the list with a row for each item, as text and never as markup", () => {
    f.say({ type: "library:room", room: ROOM });
    const rows = [...f.window.document.querySelectorAll("#list .room-item")];
    expect(rows.map((r) => r.getAttribute("data-room-item"))).toEqual(["the-proposal", "pricing"]);
    expect(rows[0]!.querySelector(".room-item-title")!.textContent).toBe("The proposal");
    expect(rows[0]!.querySelector(".room-item-badge")!.textContent).toBe("New");
    expect(rows[0]!.querySelector(".room-item-about")!.textContent).toBe("The four phases in full.");
    expect(rows[1]!.hasAttribute("data-shut")).toBe(true);
    expect(rows[1]!.querySelector(".room-item-opens")!.textContent).toBe("Opens after you accept the terms");
    // A title is words: what looks like markup in one is drawn as its characters.
    expect(f.window.document.querySelector("#list img")).toBeNull();
    expect((f.window as unknown as { pwned?: number }).pwned).toBeUndefined();
    expect(f.window.document.querySelector("#list .room-section-title")!.textContent).toBe("For your directors");
    expect(f.window.document.getElementById("list")!.textContent).not.toContain("Shown outside a room.");
  });

  it("draws the author's own row where the list holds a template, for the section it names", () => {
    f.say({ type: "library:room", room: ROOM });
    const cards = [...f.window.document.querySelectorAll("#cards > li.card")];
    expect(cards).toHaveLength(1);
    expect(cards[0]!.getAttribute("data-room-item")).toBe("pricing");
    expect(cards[0]!.querySelector("small")!.textContent).toBe("Opens after you accept the terms");
    // A slot with nothing to say is taken out, not left empty.
    expect(cards[0]!.querySelector("i")).toBeNull();
  });

  it("never says the reader is active for a script's own events: only the browser's count (a trusted one is a real browser's)", () => {
    for (const type of ["pointerdown", "keydown", "wheel", "scroll"]) f.window.dispatchEvent(new (f.window as unknown as { Event: typeof Event }).Event(type, { bubbles: true }));
    click(f, f.window.document.getElementById("cta")!);
    expect(of(f, "library:active")).toEqual([]);
  });

  it("a press on a link tells the page around it the item's name, and nothing else", () => {
    f.say({ type: "library:room", room: ROOM });
    click(f, f.window.document.querySelector("#cta b")!);
    click(f, f.window.document.querySelector("#list .room-item")!);
    expect(of(f, "library:open")).toEqual([{ type: "library:open", item: "The proposal" }, { type: "library:open", item: "the-proposal" }]);
    // An ordinary link out is still the page's to ask the reader about.
    click(f, f.window.document.getElementById("out")!);
    expect(of(f, "library:link")).toEqual([{ type: "library:link", href: "https://example.test/" }]);
  });

  it("the question box hands the reader's words to the page around it, once, and says what came back", () => {
    f.say({ type: "library:room", room: ROOM });
    const box = f.window.document.getElementById("ask")!;
    const input = box.querySelector("textarea")!;
    const send = box.querySelector("button")!;
    click(f, send);
    expect(of(f, "library:ask")).toEqual([]);
    input.value = "  When can we start?  ";
    click(f, send);
    click(f, send);
    expect(of(f, "library:ask")).toEqual([{ type: "library:ask", body: "When can we start?" }]);
    expect(send.disabled).toBe(true);
    f.say({ type: "library:asked", ok: false, note: "" });
    expect(input.value).toBe("  When can we start?  ");
    expect(send.disabled).toBe(false);
    click(f, send);
    f.say({ type: "library:asked", ok: true, note: "Thank you. <b>Sent</b>." });
    expect(input.value).toBe("");
    expect(box.querySelector(".room-ask-status")!.textContent).toBe("Thank you. <b>Sent</b>.");
    expect(box.querySelector(".room-ask-status b")).toBeNull();
  });

  it("a box that is switched off (a preview) is drawn off and hands nothing over", () => {
    f.say({ type: "library:room", room: { ...ROOM, ask: { on: false, to: "Bastian", note: "Off in a preview." } } });
    const box = f.window.document.getElementById("ask")!;
    expect(box.querySelector("textarea")!.disabled).toBe(true);
    expect(box.querySelector(".room-ask-status")!.textContent).toBe("Off in a preview.");
    box.querySelector("textarea")!.value = "Hello";
    click(f, box.querySelector("button")!);
    f.window.room!.send("Hello");
    expect(of(f, "library:ask")).toEqual([]);
  });

  it("fills the room's name, who sent it and their welcome message, as text, and hides what the room does not have", () => {
    const g = frame(`
      <h1 id="name" data-room-name>Outside a room</h1>
      <div id="by" data-room-sender></div>
      <p id="own" data-room-sender>From <b data-room-text="name"></b> at <i data-room-text="organisation"></i><u data-room-text="email"></u></p>
      <div id="note" data-room-note><p>Outside a room.</p></div>`);
    const doc = g.window.document;
    g.say({ type: "library:room", room: { ...ROOM, sender: { name: 'Bastian <img src=x onerror="window.pwned=1">', organisation: "Codefox", email: "a@codefox.test" }, note: "Hi Ana,\nhere it is.\n\n<b>Second</b> paragraph." } });
    expect(doc.getElementById("name")!.textContent).toBe(ROOM.name);
    expect(doc.querySelector("#by .room-sender-name")!.textContent).toBe('Bastian <img src=x onerror="window.pwned=1">');
    expect(doc.querySelector("#by .room-sender-org")!.textContent).toBe("Codefox");
    expect(doc.querySelector("#by img")).toBeNull();
    // The author's own markup is kept; a word the room does not give (an address) is taken out, never filled.
    expect(doc.getElementById("own")!.textContent).toBe('From Bastian <img src=x onerror="window.pwned=1"> at Codefox');
    const lines = [...doc.querySelectorAll("#note .room-note-line")].map((p) => p.textContent);
    expect(lines).toEqual(["Hi Ana,\nhere it is.", "<b>Second</b> paragraph."]);
    expect(doc.querySelector("#note b")).toBeNull();
    expect((g.window as unknown as { pwned?: number }).pwned).toBeUndefined();
    expect((g.window.room as unknown as { sender: { name: string }; note: string }).sender.name).toContain("Bastian");

    const h = frame(`<div id="by" data-room-sender>x</div><div id="note" data-room-note>y</div>`);
    h.say({ type: "library:room", room: ROOM });
    expect(h.window.document.getElementById("by")!.hasAttribute("hidden")).toBe(true);
    expect(h.window.document.getElementById("note")!.hasAttribute("hidden")).toBe(true);
  });

  it("gives a scripted page the same facts, frozen, and the same two requests", () => {
    let heard = 0;
    f.window.document.addEventListener("room", () => heard++);
    f.say({ type: "library:room", room: ROOM });
    expect(heard).toBe(1);
    expect(f.window.room!.items).toHaveLength(2);
    expect(Object.isFrozen(f.window.room)).toBe(true);
    expect(Object.isFrozen(f.window.room!.items[0])).toBe(true);
    f.window.room!.open("pricing");
    f.window.room!.send("One more thing");
    expect(of(f, "library:open")).toEqual([{ type: "library:open", item: "pricing" }]);
    expect(of(f, "library:ask")).toEqual([{ type: "library:ask", body: "One more thing" }]);
  });
});
