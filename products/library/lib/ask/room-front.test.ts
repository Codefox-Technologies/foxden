import { describe, expect, it } from "vitest";
import { designColours, deriveAccent, contrast, PAPER } from "@/lib/rooms/look";
import { designRequest, givenWords, type DesignFacts } from "./room-front";
import { blanksIn, DESIGN_LEFT_BLANKS, finishDesign, undashed, unsizedByWindow } from "./room-front-finish";

/**
 * A room's front page designed by AI (./room-front.ts asks, ./room-front-finish.ts reads the answer before it is
 * kept). Production: a room with no items came back with "[Document title]" three times, under a heading
 * that read "Welcome, there" and an em dash, in black and white though the dialog said "in your colours".
 */
const facts = (over: Partial<DesignFacts> = {}): DesignFacts => ({
  room: "Apex: the proposal",
  organisation: "Northwind",
  preparedFor: "Apex Rigging",
  sender: "Ada Lovelace",
  message: null,
  colours: designColours(deriveAccent("#b3261e")),
  logo: false,
  sections: [{ heading: null, items: [{ title: "Working with us", about: "How we run a project", kind: null, shut: false }] }],
  ...over,
});
const page = (body: string, css = "body{margin:0}") => `<!doctype html><html lang="en"><head><style>${css}</style></head><body>${body}</body></html>`;
const finish = (html: string, given = "", logo: string | null = null) => finishDesign(html, { given, logo });
const saved = (html: string, given = "", logo: string | null = null) => {
  const done = finish(html, given, logo);
  if (!done.ok) throw new Error(done.message);
  return done.html;
};

describe("what the model is asked for", () => {
  it("is told exactly what the room holds, and that a room with nothing in it gets the welcome alone", () => {
    const full = designRequest(facts(), "");
    expect(full.user).toContain('items="1"');
    expect(full.user).toContain('<item title="Working with us">How we run a project</item>');
    expect(full.user).not.toContain("<empty>");
    const empty = designRequest(facts({ sections: [] }), "");
    expect(empty.user).toContain('items="0"');
    expect(empty.user).toContain("<empty>This room holds no items yet. The page is the welcome alone.</empty>");
    expect(empty.user).not.toContain("<item");
    expect(empty.system).toContain("name only the items listed there");
    expect(empty.system).toContain("the page is the welcome and the question box alone: no overview, no list, no cards");
  });

  it("never asks for a placeholder, a dash or a stand-in for a name, and says how the page greets", () => {
    const { system, user } = designRequest(facts(), "Calm");
    expect(system).not.toContain("placeholder in square brackets for the person to fill");
    expect(system).toContain("never write a placeholder for one: no square brackets");
    expect(system).toContain("Never use an em dash or an en dash");
    expect(system).toContain('<h1>Welcome<span data-reader-field="first_name" data-before=", "></span></h1>');
    expect(system).toContain('Never write a stand-in for a name, such as "there"');
    // The request itself keeps the house rule it states.
    expect(system + user).not.toMatch(/[\u2012-\u2015]/);
    expect(system).not.toContain(">there<");
  });

  it("is told the frame is as tall as the page, so nothing is sized by the window", () => {
    expect(designRequest(facts(), "").system).toContain("no vh, svh, dvh or lvh units, no height: 100% and no min-height on html or body");
  });

  it("carries the brand's colour where one is set, and a quiet neutral where none is", () => {
    const brand = designColours(deriveAccent("#b3261e"));
    expect(brand.set).toBe(true);
    const branded = designRequest(facts({ colours: brand }), "").user;
    expect(branded).toContain(`Accent ${brand.accent}`);
    expect(branded).toContain(`a soft ground in its family for a band or a panel ${brand.tint}`);
    expect(branded).toContain("Never black and white alone.");
    // Each text role holds its contrast on paper, and the soft ground still carries the ink.
    expect(contrast(brand.ink, PAPER)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(brand.muted, PAPER)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(brand.ink, brand.tint)).toBeGreaterThanOrEqual(4.5);
    expect(brand.tint).not.toBe(PAPER);
    const none = designColours(null);
    expect(none.set).toBe(false);
    const plain = designRequest(facts({ colours: none }), "").user;
    expect(plain).toContain("the company has set no brand colour");
    expect(plain).not.toContain("Never black and white alone.");
    expect(contrast(none.ink, none.tint)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(none.muted, PAPER)).toBeGreaterThanOrEqual(4.5);
  });

  it("asks for the logo only where the room has one to give, and never for an address", () => {
    expect(designRequest(facts({ logo: true }), "").user).toContain('Write <img data-brand-logo alt="Northwind"> once');
    const none = designRequest(facts({ logo: false }), "").user;
    expect(none).toContain("Logo: none to place. Do not write an <img>.");
    expect(designRequest(facts({ logo: true }), "").user).not.toMatch(/https?:\/\//);
  });
});

describe("a page that is the whole room", () => {
  it("is asked to place the room's elements itself: a link to each item or the list, and the question box, with no address of its own", () => {
    const { system } = designRequest(facts(), "");
    expect(system).toContain("Your page is the whole room");
    for (const element of ['data-room-item="<that item\'s exact title>"', "<div data-room-items></div>", "<div data-room-ask></div>"]) expect(system).toContain(element);
    expect(system).toContain("Never write an href, a URL, a form or a script for any of this");
    expect(system).not.toContain("the room lists its documents under your page");
  });

  it("keeps a link that names one of the room's items, and takes the mark off one that names nothing the room holds", () => {
    const html = page('<main><h1>Welcome</h1><a class="card" data-room-item="working with us">Working with us</a><a class="card" data-room-item="Pricing">Pricing</a><div data-room-items></div><section><h2>Questions</h2><div data-room-ask></div></section></main>');
    const done = finishDesign(html, { given: "", logo: null, items: ["Working with us"] });
    if (!done.ok) throw new Error(done.message);
    expect(done.html).toContain('data-room-item="working with us"');
    expect(done.html).not.toContain('data-room-item="Pricing"');
    expect(done.html).toContain(">Pricing</a>");
    // The list and the question box are empty by design: neither is taken for a hollow part.
    expect(done.html).toContain('<div data-room-items=""></div>');
    expect(done.html).toContain('<div data-room-ask=""></div>');
  });
});

describe("a blank the model left", () => {
  it("is words in square brackets the room did not give", () => {
    expect(blanksIn("[Document title] and [Short description of the document]", "")).toEqual(["[Document title]", "[Short description of the document]"]);
    expect(blanksIn("See note [1], tick [x], and [DRAFT] Proposal", "[DRAFT] Proposal")).toEqual([]);
    expect(blanksIn("[DRAFT] Proposal", "")).toEqual(["[DRAFT]"]);
  });

  it("is taken out with its card, the list it emptied and the heading over nothing: the page that was seen in production", () => {
    const html = page(
      `<header data-section="welcome" id="welcome"><h1>Welcome</h1><p>We have put this room together for you.</p></header>` +
        `<section data-section="inside" id="inside"><h2>What's inside</h2><div class="cards">` +
        `<div class="card"><h3>[Document title]</h3><p>[Short description of the document]</p></div>`.repeat(3) +
        `</div></section><footer data-section="close" id="close"><p>Looking forward to hearing your thoughts.</p></footer>`,
    );
    const done = finish(html);
    expect(done.ok).toBe(true);
    if (!done.ok) return;
    expect(done.stripped).toBeGreaterThanOrEqual(3);
    expect(done.html.replace(/<style>[\s\S]*?<\/style>/, "")).not.toContain("[");
    expect(done.html).not.toContain("What's inside");
    expect(done.html).not.toContain('class="card"');
    expect(done.html).toContain("We have put this room together for you.");
    expect(done.html).toContain("Looking forward to hearing your thoughts.");
  });

  it("leaves a real item beside it, and a title of the room's own that holds brackets", () => {
    const html = page(`<h1>Welcome</h1><ul><li><strong>Working with us</strong> How we run a project</li><li><strong>[Second document]</strong></li><li>[DRAFT] Proposal</li></ul>`);
    const out = saved(html, "[DRAFT] Proposal");
    expect(out).toContain("Working with us");
    expect(out).toContain("[DRAFT] Proposal");
    expect(out).not.toContain("[Second document]");
  });

  it("refuses, in a plain sentence, a page that is nothing but blanks", () => {
    expect(finish(page(`<h2>[Heading]</h2><p>[Welcome text]</p>`))).toEqual({ ok: false, message: DESIGN_LEFT_BLANKS });
    expect(DESIGN_LEFT_BLANKS).not.toMatch(/[\u2012-\u2015]/);
  });
});

describe("what is saved", () => {
  it("keeps no em dash and no en dash, in what is read or read aloud", () => {
    expect(undashed("Welcome \u2014 glad to have your team here")).toBe("Welcome, glad to have your team here");
    expect(undashed("2019\u20132024 and pages 3 \u2013 9")).toBe("2019-2024 and pages 3-9");
    expect(undashed("One thing\u2014and another \u2013 a third")).toBe("One thing, and another, a third");
    expect(undashed("Ends on one \u2014.")).toBe("Ends on one.");
    const out = saved(page(`<h1 title="A \u2014 B">Welcome &mdash; glad to have you</h1><img alt="Logo &ndash; mark" src="data:image/png;base64,AA==">`, "body{margin:0} /* a \u2014 in a comment is no one's to read */"));
    expect(out).toContain("Welcome, glad to have you");
    expect(out).toContain('title="A, B"');
    expect(out).toContain('alt="Logo, mark"');
    expect(out.replace(/<style>[\s\S]*?<\/style>/, "")).not.toMatch(/[\u2012-\u2015]/);
  });

  it("greets a reader by name and never says \"there\": the name's element is saved empty, its lead drawn only with a name", () => {
    // What the model wrote in production, against the request.
    const out = saved(page(`<h1>Welcome, <span data-reader-field="first_name">there</span> \u2014 glad to have <span data-reader-field="company">your team</span> here</h1>`));
    expect(out).toContain('<h1>Welcome<span data-reader-field="first_name" data-before=", "></span>, glad to have <span data-reader-field="company">your team</span> here</h1>');
    expect(out).not.toContain("there");
    expect(out).toContain("[data-reader-field][data-before]:not(:empty)::before{content:attr(data-before)}");
    // Written as asked, it is left as written, and the rule is there once.
    const asked = saved(page(`<h1>Welcome<span data-reader-field="first_name" data-before=", "></span></h1><p>Dear <span data-reader-field="name">Guest</span></p>`));
    expect(asked).toContain('<h1>Welcome<span data-reader-field="first_name" data-before=", "></span></h1>');
    expect(asked).toContain('<p>Dear<span data-reader-field="name" data-before=" "></span></p>');
    expect(asked.match(/::before\{content:attr\(data-before\)\}/g)).toHaveLength(1);
    expect(saved(asked).match(/::before\{content:attr\(data-before\)\}/g)).toHaveLength(1);
  });

  it("puts the brand's own logo in as bytes where the room has one, and takes the picture out where it has none", () => {
    const html = page(`<header><img data-brand-logo alt="Northwind"><h1>Welcome</h1></header>`);
    expect(saved(html, "", "data:image/png;base64,AAAA")).toContain('<img data-brand-logo="" alt="Northwind" src="data:image/png;base64,AAAA">');
    const none = saved(html);
    expect(none).not.toContain("<img");
    expect(none).toContain("<h1>Welcome</h1>");
    // An address is never what fills it.
    expect(saved(page(`<img data-brand-logo src="https://elsewhere.example/logo.png" srcset="https://elsewhere.example/2x.png 2x" alt="N"><h1>Welcome</h1>`), "", "data:image/png;base64,AAAA")).not.toContain("elsewhere.example");
  });

  it("sizes nothing by the window, so the frame is as tall as the page says and no taller", () => {
    expect(unsizedByWindow("body{margin:0;min-height:100vh;padding:40px}")).toBe("body{margin:0;padding:40px}");
    expect(unsizedByWindow("html, body { height: 100%; }\n.hero{min-height:100vh}")).toBe("html, body { }\n.hero{min-height:100vh}");
    expect(unsizedByWindow("body{min-height:100dvh}")).toBe("body{}");
    expect(unsizedByWindow(".card{height:100%}body{line-height:1.5}")).toBe(".card{height:100%}body{line-height:1.5}");
    const out = saved(page(`<h1>Welcome</h1>`, "*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;flex-direction:column}"));
    expect(out).not.toContain("100vh");
    expect(out).toContain("display:flex");
  });

  it("reads the room's own words against a bracket, title and brief alike", () => {
    expect(givenWords(facts({ message: "Hello [team]" }), "Lead with [Phase 1]")).toContain("Hello [team]");
    expect(blanksIn("[Phase 1] comes first", givenWords(facts(), "Lead with [Phase 1]"))).toEqual([]);
  });
});
