// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { runtimeScript } from "./runtime";

/**
 * What the runtime gives a page and what it tells the page around it (./runtime.ts), run as the frame runs it, in a
 * document of its own: memory that lives while the page is open, a window for a page that says it is an app, the
 * frame's key read once and answered with, and the answer's nonce on every script the page's own script adds.
 */
const ORIGIN = "https://library.test";

interface Frame {
  window: Window & typeof globalThis;
  posted: Array<Record<string, unknown>>;
  say(data: unknown, from?: { source?: unknown; origin?: string }): void;
  /** Once the frame's own load has been and gone: the runtime looks at the page again then, as it does in a browser. */
  loaded(): Promise<void>;
}

function frame(opts: { html?: string; name?: string; nonce?: string; before?: (win: Frame["window"]) => void } = {}): Frame {
  document.body.innerHTML = "";
  const iframe = document.createElement("iframe");
  document.body.appendChild(iframe);
  const win = iframe.contentWindow as unknown as Frame["window"];
  const posted: Frame["posted"] = [];
  const parent = { postMessage: (msg: Record<string, unknown>, origin: string) => origin === ORIGIN && posted.push(msg) };
  Object.defineProperty(win, "parent", { value: parent, configurable: true });
  win.document.open();
  win.document.write(opts.html ?? "<!doctype html><html><head></head><body><p>page</p></body></html>");
  win.document.close();
  // jsdom lays nothing out: every box is empty. Enough of a layout for the runtime to tell a screen that is shown
  // from one that is not: a box for every element (where its data-box says: left, top, width, height), and none for
  // one that is, or stands inside, something hidden or a dialog that is not open.
  win.Element.prototype.getBoundingClientRect = function (this: Element) {
    const shown = !this.closest("[hidden]") && !(this as HTMLElement).closest<HTMLElement>('[style*="display: none"], [style*="display:none"]') && !this.closest(".off") && !this.closest("dialog:not([open])");
    const [left = 0, top = 0, width = 320, height = 200] = shown ? (this.getAttribute("data-box") ?? "").split(",").filter(Boolean).map(Number) : [0, 0, 0, 0];
    return { top, left, width, height, right: left + width, bottom: top + height, x: left, y: top } as DOMRect;
  };
  // What a page's own script might have done before the runtime's first look, for a test to say.
  opts.before?.(win);
  if (opts.name !== undefined) win.name = opts.name;
  // The runtime is the first script of the served page, which carries the answer's nonce (inline.ts).
  if (opts.nonce) Object.defineProperty(win.document, "currentScript", { value: { nonce: opts.nonce }, configurable: true });
  (win as unknown as { eval(code: string): void }).eval(runtimeScript(ORIGIN));
  const say: Frame["say"] = (data, from = {}) => {
    const event = new win.MessageEvent("message", { data, origin: from.origin ?? ORIGIN });
    Object.defineProperty(event, "source", { value: "source" in from ? from.source : parent });
    win.dispatchEvent(event);
  };
  // jsdom calls the document complete at once and sends its load a moment later: the event is what is waited for.
  let loaded = false;
  win.addEventListener("load", () => void (loaded = true));
  return { window: win, posted, say, loaded: () => vi.waitFor(() => expect(loaded).toBe(true), { timeout: 5000 }) };
}
const of = (f: Frame, type: string) => f.posted.filter((m) => m.type === type);

describe("memory, in a frame that has none", () => {
  it("keeps localStorage and sessionStorage apart, in the page's own memory", () => {
    const { window: w } = frame();
    w.localStorage.setItem("bag", '["janus"]');
    w.localStorage.theme = "dark";
    expect(w.localStorage.getItem("bag")).toBe('["janus"]');
    expect(w.localStorage.theme).toBe("dark");
    expect(w.localStorage.length).toBe(2);
    expect(Object.keys(w.localStorage)).toEqual(["bag", "theme"]);
    expect(w.localStorage.key(1)).toBe("theme");
    expect(w.localStorage.getItem("nothing")).toBeNull();
    expect(w.sessionStorage.getItem("bag")).toBeNull();
    w.sessionStorage.setItem("step", 2 as unknown as string);
    expect(w.sessionStorage.getItem("step")).toBe("2");
    w.localStorage.removeItem("bag");
    delete (w.localStorage as unknown as Record<string, string>).theme;
    expect(w.localStorage.length).toBe(0);
    w.sessionStorage.clear();
    expect(w.sessionStorage.length).toBe(0);
    // Another frame's memory is its own: nothing is shared, and nothing outlives the page.
    expect(frame().window.localStorage.length).toBe(0);
  });

  it("keeps cookies the same way, a name and a value each", () => {
    const { window: w } = frame();
    expect(w.document.cookie).toBe("");
    w.document.cookie = "seen=1; path=/; max-age=3600";
    w.document.cookie = "who=Sam Reader";
    w.document.cookie = "seen=2";
    expect(w.document.cookie).toBe("seen=2; who=Sam Reader");
  });

  it("cannot be taken back out by the page", () => {
    const { window: w } = frame();
    const mine = w.localStorage;
    expect(() => Object.defineProperty(w, "localStorage", { value: null })).toThrow();
    expect(w.localStorage).toBe(mine);
    expect(() => Object.defineProperty(w.Document.prototype, "cookie", { get: () => "stolen" })).toThrow();
  });
});

describe("a form, which is sent nowhere", () => {
  const submit = (f: Frame, form: Element, submitter?: Element) => {
    const event = new f.window.Event("submit", { bubbles: true, cancelable: true });
    if (submitter) Object.defineProperty(event, "submitter", { value: submitter });
    form.dispatchEvent(event);
    return event;
  };

  it("is ended when nobody in the page handled it, so no frame is asked to go to its address", () => {
    const f = frame({ html: '<!doctype html><html><head></head><body><form id="a" action="https://elsewhere.test/subscribe" method="post"><button>Go</button></form></body></html>' });
    expect(submit(f, f.window.document.getElementById("a")!).defaultPrevented).toBe(true);
  });

  it("runs the page's own handler first, and leaves what it decided", () => {
    const f = frame({ html: '<!doctype html><html><head></head><body><form id="a"><button>Go</button></form></body></html>' });
    const form = f.window.document.getElementById("a")!;
    const seen: boolean[] = [];
    form.addEventListener("submit", (e) => {
      seen.push(e.defaultPrevented);
      e.preventDefault();
    });
    expect(submit(f, form).defaultPrevented).toBe(true);
    expect(seen).toEqual([false]);
  });

  it("lets a dialog's own form close its dialog, by the form's method or its button's", () => {
    const f = frame({ html: '<!doctype html><html><head></head><body><form id="a" method="DIALOG"><button>Close</button></form><form id="b" action="/x"><button id="by" formmethod="dialog">Close</button></form></body></html>' });
    const d = f.window.document;
    expect(submit(f, d.getElementById("a")!).defaultPrevented).toBe(false);
    expect(submit(f, d.getElementById("b")!, d.getElementById("by")!).defaultPrevented).toBe(false);
    expect(submit(f, d.getElementById("b")!).defaultPrevented).toBe(true);
  });
});

describe("an app's screens, told as sections", () => {
  const APP = '<!doctype html><html data-frame="window"><head></head><body><section id="shop" data-section="shop">Shop</section><section id="pay" data-section="checkout" hidden>Pay</section><section id="desk" data-section="packing" style="display: none">Desk</section></body></html>';
  const ids = (f: Frame) => of(f, "library:sections").map((m) => (m.items as Array<{ id: string }>).map((i) => i.id).join(" "));
  const last = (f: Frame) => ids(f).at(-1);
  // The runtime looks again a quarter of a second after a change: long enough to wait on a machine that is busy.
  const WAIT = { timeout: 5000 };

  it("tells only the screen the page is showing, not the ones behind it", () => {
    const f = frame({ html: APP });
    expect(last(f)).toBe("shop");
    expect((of(f, "library:sections").at(-1)!.items as unknown[])[0]).toEqual({ id: "shop", top: 0, height: 200 });
  });

  it("tells them again when the app swaps one screen for another, though its size never changed", async () => {
    const f = frame({ html: APP });
    const d = f.window.document;
    d.getElementById("shop")!.hidden = true;
    d.getElementById("pay")!.hidden = false;
    await vi.waitFor(() => expect(last(f)).toBe("checkout"), WAIT);
    // By a class or a style as well as by the hidden attribute.
    d.getElementById("pay")!.className = "off";
    d.getElementById("desk")!.style.display = "block";
    await vi.waitFor(() => expect(last(f)).toBe("packing"), WAIT);
    // And none, between two screens.
    d.getElementById("desk")!.remove();
    await vi.waitFor(() => expect(last(f)).toBe(""), WAIT);
  });

  it("tells them again when the address changes, for an app whose screens follow it with no script of their own", async () => {
    // What a stylesheet's :target does, which no change to the document shows: one box gone, another there. (The
    // box is this test's stand-in for layout; the attribute that sets it is none the runtime watches.)
    const f = frame({ html: '<!doctype html><html><head></head><body><section id="shop" data-section="shop">Shop</section><section id="pay" data-section="checkout" data-box="0,0,0,0">Pay</section></body></html>' });
    const d = f.window.document;
    await f.loaded();
    expect(last(f)).toBe("shop");
    d.getElementById("shop")!.setAttribute("data-box", "0,0,0,0");
    d.getElementById("pay")!.removeAttribute("data-box");
    const before = ids(f).length;
    await new Promise((r) => setTimeout(r, 350));
    expect(ids(f).length).toBe(before);
    f.window.dispatchEvent(new f.window.Event("hashchange"));
    await vi.waitFor(() => expect(last(f)).toBe("checkout"), WAIT);
  });

  it("says nothing while what is shown stays the same, and a few times a second at most while it changes", async () => {
    const f = frame({ html: APP });
    const d = f.window.document;
    const before = ids(f).length;
    // A page that is busy without changing screens: a counter, a class that comes and goes.
    for (let i = 0; i < 40; i++) {
      d.getElementById("shop")!.appendChild(d.createElement("i"));
      d.body.classList.toggle("busy");
      await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, 400));
    expect(ids(f).length).toBe(before);
    // Forty swaps in a fifth of a second are told as one or two: four times a second at most, however long it took.
    const began = Date.now();
    for (let i = 0; i < 41; i++) {
      d.getElementById("shop")!.hidden = i % 2 === 0;
      d.getElementById("pay")!.hidden = i % 2 === 1;
      await new Promise((r) => setTimeout(r, 5));
    }
    await vi.waitFor(() => expect(last(f)).toBe("checkout"), WAIT);
    expect(ids(f).length - before).toBeLessThanOrEqual(Math.ceil((Date.now() - began) / 250) + 1);
  });

  it("asks the browser, where it can say, whether a screen is drawn and visible, opacity included", () => {
    const asked: unknown[] = [];
    const f = frame({
      html: '<!doctype html><html><head></head><body><section data-section="a">A</section><section id="b" data-section="b">B</section></body></html>',
      before: (w) => {
        (w.Element.prototype as unknown as { checkVisibility(o: unknown): boolean }).checkVisibility = function (this: Element, o: unknown) {
          asked.push(o);
          return this.id !== "b";
        };
      },
    });
    expect(last(f)).toBe("a");
    expect(asked[0]).toEqual({ visibilityProperty: true, opacityProperty: true });
  });

  it("leaves out a slide wholly off to a side of the frame, and tells a section again when only its place changed", () => {
    const wide = 1024;
    const f = frame({
      html: `<!doctype html><html><head></head><body><section data-section="before" data-box="-320,0,320,200">1</section><section id="now" data-section="now" data-box="0,0,320,200">2</section><section data-section="edge" data-box="${wide - 2},0,320,200">3</section><section data-section="sliver" data-box="${wide - 0.02},0,320,200">3</section><section data-section="after" data-box="${wide},0,320,200">4</section><a data-section="mark" data-box="0,40,0,0"></a></body></html>`,
      // A browser that can say what is drawn: an empty box is then no sign that something is hidden.
      before: (w) => void ((w.Element.prototype as unknown as { checkVisibility(): boolean }).checkVisibility = () => true),
    });
    expect(f.window.innerWidth).toBe(wide);
    // An empty mark in the page is still a place in it; a slide that is wholly past either edge is not on screen.
    expect(last(f)).toBe("now edge mark");
    const count = ids(f).length;
    f.window.document.getElementById("now")!.setAttribute("data-box", "0,300,320,200");
    f.window.dispatchEvent(new f.window.Event("resize"));
    expect(ids(f).length).toBe(count + 1);
    expect((of(f, "library:sections").at(-1)!.items as Array<{ id: string; top: number }>).find((i) => i.id === "now")!.top).toBe(300);
    // And nothing is sent again while nothing moved.
    f.window.dispatchEvent(new f.window.Event("resize"));
    expect(ids(f).length).toBe(count + 1);
  });

  it("looks again when a dialog opens, a section is renamed, a box is ticked, something toggles or a fade ends", async () => {
    const f = frame({ html: '<!doctype html><html><head></head><body><section id="shop" data-section="shop">Shop</section><dialog id="d"><section data-section="confirm">Sure?</section></dialog><section id="tab" data-section="tab">Tab</section></body></html>' });
    const d = f.window.document;
    await f.loaded();
    expect(last(f)).toBe("shop tab");
    d.getElementById("d")!.setAttribute("open", "");
    await vi.waitFor(() => expect(last(f)).toBe("shop confirm tab"), WAIT);
    d.getElementById("shop")!.setAttribute("data-section", "store");
    await vi.waitFor(() => expect(last(f)).toBe("store confirm tab"), WAIT);
    // Changes no attribute shows (a stylesheet's :checked, a popover, the end of a fade): the event is the sign.
    const boxes = f.window.Element.prototype.getBoundingClientRect;
    let gone = "tab";
    for (const [event, hides] of [["change", "tab"], ["toggle", "shop"], ["transitionend", "tab"], ["animationend", "shop"]] as const) {
      gone = hides;
      // The runtime keeps its own copy of the browser's function, so the layout is changed where that copy reads it.
      for (const el of d.querySelectorAll<HTMLElement>("#shop, #tab")) el.classList.toggle("off", el.id === gone);
      // A class is a change it sees by itself: wait for it, then show the event alone is enough for one it does not.
      await vi.waitFor(() => expect(last(f)).toBe(gone === "tab" ? "store confirm" : "confirm tab"), WAIT);
      for (const el of d.querySelectorAll<HTMLElement>("#shop, #tab")) el.setAttribute("data-box", el.id === gone ? "0,0,320,200" : "0,500,320,200");
      const before = ids(f).length;
      await new Promise((r) => setTimeout(r, 350));
      expect(ids(f).length, event).toBe(before);
      d.getElementById("tab")!.dispatchEvent(new f.window.Event(event, { bubbles: event !== "toggle" }));
      await vi.waitFor(() => expect(ids(f).length, event).toBe(before + 1), WAIT);
    }
    expect(boxes).toBe(f.window.Element.prototype.getBoundingClientRect);
  });

  it("keeps looking after a page clears every timer there is, its own included", async () => {
    const f = frame({ html: APP });
    const d = f.window.document;
    await f.loaded();
    d.getElementById("shop")!.hidden = true;
    d.getElementById("pay")!.hidden = false;
    // A page's way of stopping all its timers, a moment after the swap: the runtime's look was among them.
    await new Promise((r) => setTimeout(r, 30));
    let id = f.window.setTimeout(() => {}, 0) as unknown as number;
    while (id--) f.window.clearTimeout(id);
    await new Promise((r) => setTimeout(r, 400));
    expect(last(f)).toBe("shop");
    // The next change, a second on, is seen all the same, and with it what was missed.
    await new Promise((r) => setTimeout(r, 700));
    d.body.classList.add("later");
    await vi.waitFor(() => expect(last(f)).toBe("checkout"), WAIT);
  });

  it("is the page's own count: a page that breaks it, before or after, still gets its room and its reader", () => {
    // Its script replaced what the runtime asks the browser with: the runtime asks with its own copies.
    const f = frame({ html: APP });
    const broken = () => {
      throw new Error("the page's own");
    };
    f.window.Element.prototype.getBoundingClientRect = broken;
    f.window.Element.prototype.getAttribute = broken;
    (f.window.Element.prototype as unknown as { checkVisibility: unknown }).checkVisibility = broken;
    f.window.document.getElementById("shop")!.hidden = true;
    f.window.dispatchEvent(new f.window.Event("resize"));
    expect(last(f)).toBe("");
    // And where the count itself cannot be made, nothing after it is lost.
    const g = frame({
      html: APP,
      before: (w) => Object.defineProperty(w, "innerWidth", { get: broken, configurable: true }),
    });
    expect(of(g, "library:sections")).toEqual([]);
    expect(of(g, "library:ready")).toHaveLength(1);
  });
});

describe("a window, for a page that says it is an app", () => {
  it("asks for one before anything else, and reports no heights", () => {
    const f = frame({ html: '<!doctype html><html data-frame="window"><head></head><body><section data-section="shop"><h1>Shop</h1></section></body></html>' });
    expect(f.posted[0]).toEqual({ type: "library:window" });
    expect(of(f, "library:height")).toEqual([]);
    // Its sections are still told, so a room counts the screens it marks.
    expect(of(f, "library:sections")[0]).toMatchObject({ items: [{ id: "shop" }] });
    expect(of(f, "library:ready")).toHaveLength(1);
  });

  it("is a sheet as tall as its content when it does not say so", () => {
    const f = frame();
    expect(of(f, "library:window")).toEqual([]);
    expect(of(f, "library:height")).toHaveLength(1);
    expect(frame({ html: '<!doctype html><html data-frame="sheet"><head></head><body></body></html>' }).posted.map((m) => m.type)).not.toContain("library:window");
  });
});

describe("the frame's key", () => {
  it("is read once, before the page runs, and wiped", () => {
    const f = frame({ name: "0123456789abcdef0123456789abcdef" });
    expect(f.window.name).toBe("");
    f.say({ type: "library:still", n: "7" });
    expect(of(f, "library:here")).toEqual([{ type: "library:here", n: "7", k: "0123456789abcdef0123456789abcdef" }]);
  });

  it("is told only to the page around it, and only when asked in the shape it asks in", () => {
    const f = frame({ name: "secret-key" });
    f.say({ type: "library:still", n: "1" }, { origin: "https://elsewhere.test" });
    f.say({ type: "library:still", n: "1" }, { source: f.window });
    f.say({ type: "library:still", n: 1 });
    f.say({ type: "library:still", n: "x".repeat(65) });
    f.say({ type: "library:still" });
    expect(of(f, "library:here")).toEqual([]);
    // What the page itself can post carries no key: only this script's own call does, and that goes to the parent alone.
    expect(JSON.stringify(f.posted)).not.toContain("secret-key");
  });

  it("answers though the page keeps every message to itself: this script hears it first", () => {
    const f = frame({ name: "0123456789abcdef0123456789abcdef" });
    f.window.addEventListener("message", (e) => e.stopImmediatePropagation(), true);
    f.say({ type: "library:still", n: "9" });
    expect(of(f, "library:here")).toEqual([{ type: "library:here", n: "9", k: "0123456789abcdef0123456789abcdef" }]);
  });

  it("answers with an empty key where the frame was given none, which the page around it does not take", () => {
    const f = frame();
    f.say({ type: "library:still", n: "7" });
    expect(of(f, "library:here")).toEqual([{ type: "library:here", n: "7", k: "" }]);
  });
});

describe("the answer's nonce", () => {
  it("is given to every script the page's own script puts in the document", () => {
    const { window: w } = frame({ nonce: "N0nce" });
    const d = w.document;
    const made = d.createElement("script");
    d.head.appendChild(made);
    expect(made.getAttribute("nonce")).toBe("N0nce");

    const holder = d.createElement("div");
    const inner = d.createElement("script");
    holder.appendChild(inner);
    const svg = d.createElementNS("http://www.w3.org/2000/svg", "script");
    holder.appendChild(svg);
    d.body.append(holder);
    expect(inner.getAttribute("nonce")).toBe("N0nce");
    expect(svg.getAttribute("nonce")).toBe("N0nce");

    const fragment = d.createDocumentFragment();
    const late = d.createElement("script");
    late.setAttribute("nonce", "the-page's-own");
    fragment.appendChild(late);
    d.body.insertBefore(fragment, null);
    expect(late.getAttribute("nonce")).toBe("N0nce");

    const marked = d.createElement("div");
    d.body.appendChild(marked);
    marked.innerHTML = "<p>text</p><script>1</script>";
    expect(marked.querySelector("script")!.getAttribute("nonce")).toBe("N0nce");
    marked.insertAdjacentHTML("beforeend", "<script>2</script>");
    expect([...marked.querySelectorAll("script")].map((s) => s.getAttribute("nonce"))).toEqual(["N0nce", "N0nce"]);
    // Nothing else is given one.
    expect(marked.querySelector("p")!.hasAttribute("nonce")).toBe(false);

    // And by every other way a node reaches the document.
    const ways: Array<[string, (s: HTMLScriptElement, at: HTMLElement) => void]> = [
      ["prepend", (s, at) => at.prepend(s)],
      ["before", (s, at) => at.before(s)],
      ["after", (s, at) => at.after(s)],
      ["replaceWith", (s, at) => at.replaceWith(s)],
      ["replaceChildren", (s, at) => at.replaceChildren(s)],
      ["replaceChild", (s, at) => at.parentNode!.replaceChild(s, at)],
      ["insertAdjacentElement", (s, at) => void at.insertAdjacentElement("beforeend", s)],
      ["Range.insertNode", (s, at) => { const r = d.createRange(); r.selectNodeContents(at); r.insertNode(s); }],
    ];
    for (const [name, put] of ways) {
      const at = d.createElement("div");
      d.body.appendChild(at);
      const s = d.createElement("script");
      put(s, at);
      expect(s.isConnected, name).toBe(true);
      expect(s.getAttribute("nonce"), name).toBe("N0nce");
    }
  });

  it("is given to nothing where the page was served without one", () => {
    const { window: w } = frame();
    const made = w.document.createElement("script");
    w.document.head.appendChild(made);
    expect(made.hasAttribute("nonce")).toBe(false);
  });
});
