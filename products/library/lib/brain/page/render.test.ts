import { describe, expect, it } from "vitest";
import type { Cite } from "../brief/assemble";
import { claimOf, composeOverview, droppedWords, EMPTY, isOurs, lineBody, lineWords, NOT_YET, parsePage, readAnswer, readTemplate, type DeliveryInput, type Owner, type Us } from "./render";

/**
 * An overview page's text (H6): the sections from the template, a line per claim with its numbered sources, the day
 * said once in the status line, and how a later run lands on a page a person changed: the brain's own lines rewritten where it rewrites,
 * a person's never touched, and what is new or corrected in the four middle sections proposed.
 */

const call: Cite = { pageId: "pge_call00000000000001", title: "Weekly sync, 3 Nov 2026", kind: "doc", version: 1, linked: true };
const deck: Cite = { pageId: "pge_deck00000000000001", title: "The proposal", kind: "doc", version: 3, linked: true };
const NUMBERS: Record<string, number> = { pge_call00000000000001: 1, pge_deck00000000000001: 2 };
const number = (c: { pageId: string }) => NUMBERS[c.pageId] ?? 9;
const w = lineWords("10 Nov 2026", { number });
const CALL_MARK = "[\\[1\\]](/p/pge_call00000000000001/cited?v=1)";
const DECK_MARK = "[\\[2\\]](/p/pge_deck00000000000001/cited?v=3)";
const template = readTemplate(null);
const brainOnly: Owner = () => "brain";

const first = () =>
  composeOverview({
    latest: null,
    template,
    headings: null,
    first: true,
    front: "---\ntype: overview\n---\n",
    status: w.status(),
    lines: {
      stands: [w.claim({ text: "They want the start moved to January.", cites: [call] })],
      people: [w.person({ role: "decides", name: "Ana Lopez", link: "[[Ana Lopez]]", title: "", company: "", text: "CFO", cites: [call] })],
      asked: [w.asked({ text: "Can the start move to January?", cites: [call] })],
      proposed: [w.claim({ text: "Twelve weeks for one fee.", cites: [deck] })],
      open: ["Nothing yet."],
      timeline: [w.timeline({ at: new Date("2026-11-03T10:00:00Z"), what: "call", cite: call }, "UTC")],
      sources: [w.source({ cite: call, why: [{ what: "call", at: new Date("2026-11-03T10:00:00Z") }] }, 1, "UTC")],
    },
    proposals: {},
    owner: brainOnly,
    declined: new Set(),
  });

describe("an overview's text", () => {
  it("afterwards rewrites only its own lines where it rewrites, leaves a person's alone, and proposes the rest", () => {
    const before = first().direct;
    const person = "- Decides: Bo Chen, the CEO, says Ana defers to him.";
    const edited = before.replace("## What they asked for", `${person}\n\n## What they asked for`).replace("## Timeline", "## Timeline\n\nMy own note on the timeline.");
    // A person's lines are the two they added; the template's placeholders and the rest are the brain's.
    const owner: Owner = (raw) => (lineBody(raw) === lineBody(person) || raw === "My own note on the timeline." ? "person" : "brain");
    const anaLine = before.split("\n").find((l) => l.startsWith("- Decides: [[Ana Lopez]]"))!;
    const later = composeOverview({
      latest: edited,
      template,
      headings: template.headings,
      first: false,
      front: "",
      status: lineWords("11 Nov 2026").status(),
      lines: {
        stands: [lineWords("11 Nov 2026", { number }).claim({ text: "They signed off the January start.", cites: [call] })],
        timeline: [lineWords("11 Nov 2026", { number }).timeline({ at: new Date("2026-11-04T10:00:00Z"), what: "sent", how: "email", cite: deck }, "UTC")],
        sources: [],
      },
      proposals: {
        people: [
          // A correction of the brain's own line replaces it; one of a person's line is added beside it.
          { line: w.person({ role: "decides", name: "Cy Grant", link: null, title: "", company: "", text: "the new CFO", cites: [deck] }), replaces: lineBody(anaLine) },
          { line: w.person({ role: "champions", name: "Dee Park", link: null, title: "", company: "", text: "", cites: [deck] }), replaces: person },
        ],
        // Already said, and turned down before: neither is proposed.
        asked: [{ line: w.asked({ text: "Can the start move to January?", cites: [deck] }), replaces: null }],
        open: [{ line: w.claim({ text: "Legal has not seen it.", cites: [deck] }), replaces: null }],
      },
      owner,
      declined: new Set([claimOf(w.claim({ text: "Legal has not seen it.", cites: [call] }))]),
    });
    // Written: the status, where it stands, the timeline and the sources; the person's timeline note kept after it.
    expect(later.direct).toContain("They signed off the January start.");
    expect(later.direct).not.toContain("They want the start moved to January.");
    expect(later.direct).toContain("My own note on the timeline.");
    expect(later.direct).toContain("[The proposal, v3](/p/pge_deck00000000000001/cited?v=3) sent by email");
    expect(later.direct).toContain(anaLine);
    expect(later.direct).toContain(person);
    // Proposed: Cy instead of the brain's Ana, Dee beside the person's Bo, nothing else.
    expect(later.proposed).not.toContain(anaLine);
    expect(later.proposed).toContain("- Decides: Cy Grant; the new CFO");
    expect(later.proposed).toContain(`- Champions: Dee Park ${DECK_MARK}`);
    expect(later.proposed).toContain(person);
    expect(later.proposed).not.toContain("Legal has not seen it.");
    expect(later.proposed.match(/Can the start move to January\?/g)).toHaveLength(1);
    expect(later.missing).toEqual([]);
  });

  it("writes a middle section with nothing but placeholders directly, as the first time, and proposes nothing there (review 9)", () => {
    const blank = composeOverview({
      latest: null,
      template,
      headings: null,
      first: true,
      front: "",
      status: w.status(),
      lines: { stands: [NOT_YET("the model did not answer.")], people: [NOT_YET("the model did not answer.")], asked: [EMPTY], proposed: [EMPTY], open: [EMPTY], timeline: [EMPTY], sources: [EMPTY] },
      proposals: {},
      owner: brainOnly,
      declined: new Set(),
    }).direct;
    const ana = w.person({ role: "decides", name: "Ana Lopez", link: null, title: "", company: "", text: "CFO", cites: [call] });
    const later = composeOverview({ latest: blank, template, headings: template.headings, first: false, front: "", status: w.status(), lines: {}, proposals: { people: [{ line: ana, replaces: null }] }, owner: brainOnly, declined: new Set() });
    expect(later.direct).toContain(ana);
    expect(later.direct).not.toContain("Not written yet: the model did not answer.\n\n## What they asked for");
    expect(later.proposed).toBe(later.direct);
  });

  it("counts a section as never written only when it holds a placeholder and nothing else: a person's lines, or none, mean written (re-review B)", () => {
    const base = first().direct;
    const dee = { line: w.person({ role: "champions", name: "Dee Park", link: null, title: "", company: "", text: "", cites: [call] }), replaces: null };
    const person = "- Decides: Bo Chen, by my notes.";
    // People holds only a person's line (an accepted edit, or their own): the addition is proposed beside it.
    const theirs = base.replace(/## People\n\n[\s\S]*?\n\n## /, `## People\n\n${person}\n\n## `);
    const owner: Owner = (raw) => (raw === person ? "person" : "brain");
    const a = composeOverview({ latest: theirs, template, headings: template.headings, first: false, front: "", status: w.status(), lines: {}, proposals: { people: [dee] }, owner, declined: new Set() });
    expect(a.direct).not.toContain("Dee Park");
    expect(a.proposed).toContain("Dee Park");
    expect(a.proposed).toContain(person);
    // A person emptied it: proposed too.
    const emptied = base.replace(/## People\n\n[\s\S]*?\n\n## /, "## People\n\n## ");
    const b = composeOverview({ latest: emptied, template, headings: template.headings, first: false, front: "", status: w.status(), lines: {}, proposals: { people: [dee] }, owner: brainOnly, declined: new Set() });
    expect(b.direct).not.toContain("Dee Park");
    expect(b.proposed).toContain("Dee Park");
  });

  it("leaves a section whose heading a person renamed as it is, and says so", () => {
    const renamed = first().direct.replace("## Timeline", "## History");
    const later = composeOverview({ latest: renamed, template, headings: template.headings, first: false, front: "", status: w.status(), lines: { timeline: ["- new"] }, proposals: {}, owner: brainOnly, declined: new Set() });
    expect(later.missing).toEqual(["timeline"]);
    expect(later.direct).not.toContain("- new");
  });
});

describe("the model's answer", () => {
  const readable = [
    { pageId: call.pageId, title: call.title, kind: "doc" as const, version: 1, text: "Ana asked: can the start move to January? She signs." },
    { pageId: deck.pageId, title: deck.title, kind: "doc" as const, version: 3, text: "Twelve weeks." },
    { pageId: "pge_over00000000000001", title: "Northwind overview", kind: "doc" as const, version: 2, text: "The overview." },
  ];
  const answer = (o: Record<string, unknown>) => JSON.stringify({ stands: [], people: [], asked: [], proposed: [], open: [], ...o });

  it("keeps only claims citing a page the payload carried, never the overview itself, and a quote only where a page holds it", () => {
    const got = readAnswer(
      answer({
        stands: [{ text: "Stage is proposal.", pages: [deck.pageId] }, { text: "Made up.", pages: ["pge_nothere0000000001"] }, { text: "Circular.", pages: ["pge_over00000000000001"] }],
        people: [{ name: "Ana", role: "decides", text: "signs", pages: [call.pageId], replaces: "" }],
        asked: [{ text: "Can the start move to January?", pages: [call.pageId, deck.pageId], replaces: "" }, { text: "Can you halve the fee?", pages: [call.pageId], replaces: "" }],
      }),
      readable,
      "pge_over00000000000001",
    )!;
    expect(got.stands.map((s) => s.text)).toEqual(["Stage is proposal."]);
    expect(got.people).toEqual([expect.objectContaining({ name: "Ana", role: "decides", replaces: null, cites: [expect.objectContaining({ pageId: call.pageId, version: 1 })] })]);
    // The quote is in the call, not the deck: it cites the call alone. The other is in no page and is dropped.
    expect(got.asked).toEqual([expect.objectContaining({ text: "Can the start move to January?", cites: [expect.objectContaining({ pageId: call.pageId })] })]);
  });

  // Production: the first real page, as a real model answered. Names here are made up; the faults are exact.
  const us: Us = { names: ["Codefox"], domain: "codefox.example", people: [{ name: "Bastian Hale", email: "bastian@codefox.example" }, { name: "Anselm Carter", email: "anselm@codefox.example" }] };
  const prep = { pageId: "pge_prep00000000000001", title: "Initial call prep", kind: "doc" as const, version: 2, is: "plan" as const, text: "Ask them: could you share a week of anonymized WhatsApp query volume? Read aloud: for a first project this size it is a fixed price, set after a short scoping conversation. Bastian leads the call; Anselm joins for the technical questions." };
  const brief = { pageId: "pge_brief0000000000001", title: "CRM requirements", kind: "file" as const, version: 1, is: "outside" as const, text: "Requirements by Claire Dunn, Head of Student Services, Northwind College. The CRM must log every WhatsApp enquiry. Corin Cole (COO) approves spend." };
  const sent = { pageId: deck.pageId, title: deck.title, kind: "doc" as const, version: 3, is: "sent" as const, text: "Twelve weeks for one fee of 30,000. You asked for a pilot first." };
  const callRecord = { pageId: call.pageId, title: call.title, kind: "doc" as const, version: 1, is: "call" as const, text: "Ana asked: can the start move to January? We said a pilot would be 5,000." };
  const real = [prep, brief, sent, callRecord];

  it("never lists our own people as theirs: by their organisation, their address, their name, or a first name with no other organisation (fault 2)", () => {
    const got = readAnswer(
      answer({
        people: [
          { name: "Bastian", title: "organizer", company: "Codefox", email: "", role: "decides", text: "leads the call", pages: [prep.pageId], replaces: "" },
          { name: "Anselm", title: "", company: "", email: "", role: "champions", text: "joins for the technical questions", pages: [prep.pageId], replaces: "" },
          { name: "Sam Reed", title: "", company: "", email: "sam@codefox.example", role: "other", text: "on the call", pages: [prep.pageId], replaces: "" },
          { name: "Anselm Carter", title: "", company: "A partner", email: "", role: "other", text: "", pages: [prep.pageId], replaces: "" },
          // Theirs: another organisation's Bastian, and anyone else.
          { name: "Bastian", title: "IT lead", company: "Northwind College", email: "", role: "other", text: "", pages: [brief.pageId], replaces: "" },
          { name: "Claire Dunn", title: "Head of Student Services", company: "Northwind College", email: "claire@northwind.example", role: "champions", text: "", pages: [brief.pageId], replaces: "" },
        ],
      }),
      real,
      null,
      us,
    )!;
    expect(got.people.map((p) => `${p.name}, ${p.company}`)).toEqual(["Bastian, Northwind College", "Claire Dunn, Northwind College"]);
    expect(got.dropped).toEqual({ ours: 4 });
    expect(droppedWords(got.dropped)).toBe("Left out: 4 naming one of our own people as theirs.");
    expect(isOurs({ name: "Dana", company: "Codefox Ltd", email: "" }, us)).toBe(true);
    expect(isOurs({ name: "Dana", company: "Codefoxes United", email: "" }, us)).toBe(false);
    // With no one to match against (an install that names no organisation), nobody is taken for ours.
    expect(isOurs({ name: "Bastian", company: "", email: "" }, { names: [], domain: null, people: [] })).toBe(false);
  });

  it("keeps an ask only from their side, and a proposal only from what was sent or said, however word for word our own prep holds it (fault 3)", () => {
    const got = readAnswer(
      answer({
        asked: [
          // A question we planned to ask them, quoted from our own prep sheet.
          { text: "could you share a week of anonymized WhatsApp query volume?", pages: [prep.pageId], replaces: "" },
          // Their requirement, in their document; and what they asked on a call.
          { text: "The CRM must log every WhatsApp enquiry.", pages: [brief.pageId, prep.pageId], replaces: "" },
          { text: "can the start move to January?", pages: [callRecord.pageId], replaces: "" },
          // Our own words in what we sent are not their ask either.
          { text: "You asked for a pilot first.", pages: [sent.pageId], replaces: "" },
          { text: "Can you halve the fee?", pages: [brief.pageId], replaces: "" },
        ],
        proposed: [
          // A line of our read-aloud script, as if it had been proposed.
          { text: "A fixed fee, set after a short scoping conversation.", pages: [prep.pageId], replaces: "" },
          { text: "Twelve weeks for one fee of 30,000.", pages: [sent.pageId, prep.pageId], replaces: "" },
          { text: "A pilot for 5,000, said on the call.", pages: [callRecord.pageId], replaces: "" },
        ],
      }),
      real,
      null,
      us,
    )!;
    expect(got.asked.map((a) => [a.text, a.cites.map((c) => c.pageId)])).toEqual([
      ["The CRM must log every WhatsApp enquiry.", [brief.pageId]],
      ["can the start move to January?", [callRecord.pageId]],
    ]);
    // A proposal cites only what reached them: the sent version, never the script beside it.
    expect(got.proposed.map((a) => [a.text, a.cites.map((c) => c.pageId)])).toEqual([
      ["Twelve weeks for one fee of 30,000.", [sent.pageId]],
      ["A pilot for 5,000, said on the call.", [callRecord.pageId]],
    ]);
    expect(got.dropped).toEqual({ "our-plan": 2, "not-verbatim": 1, "not-sent": 1 });
    expect(droppedWords(got.dropped)).toBe("Left out: 1 quoting words that are not in the cited page; 2 quoting our own preparation as their ask; 1 resting on no sent version or call record.");
    expect(droppedWords({})).toBeNull();
  });

  it("is nothing for an answer not in the shape asked for", () => {
    expect(readAnswer("not json", readable, null)).toBeNull();
    expect(readAnswer(JSON.stringify({ stands: [] }), readable, null)).toBeNull();
  });
});

describe("the deal's line (H12)", () => {
  it("follows Fennec on a run that writes nothing else in Where it stands, in its place, and leaves a person's line alone", () => {
    const stage = (name: string, status: "open" | "won" = "open") => w.stage({ deal: { id: "deal_h12", title: "Renewal" }, stage: name, status });
    const base = first().direct.replace("## Where it stands\n\n", `## Where it stands\n\n${stage("Proposal")}\n`);
    const mine = "- Stage in Fennec: what I heard on the phone.";
    const withMine = base.replace("## People", `${mine}\n\n## People`);
    const owner: Owner = (raw) => (lineBody(raw) === lineBody(mine) ? "person" : "brain");
    const next = composeOverview({ latest: withMine, template, headings: template.headings, first: false, front: "", status: w.status(), lines: {}, proposals: {}, owner, declined: new Set(), deal: [stage("Signed", "won")] }).direct;
    const stands = parsePage(next).sections[0]!.lines.filter((l) => l.trim());
    expect(stands).toEqual([stage("Signed", "won"), `- They want the start moved to January. ${CALL_MARK}`, mine]);
    // Hidden again: the reference alone.
    const hidden = composeOverview({ latest: next, template, headings: template.headings, first: false, front: "", status: w.status(), lines: {}, proposals: {}, owner, declined: new Set(), deal: [w.deal("deal_h12")] }).direct;
    expect(hidden).not.toContain("Signed");
    expect(hidden).toContain("- The deal in Fennec: [[fennec:deal/deal_h12]] (checked 10 Nov 2026)");
  });
});

const PLACEHOLDER = "- Started when a deal is won in Fennec: the deal and the day it was won, then how the work goes.";

describe("the Delivery section (H12)", () => {
  const won = w.won({ deal: { id: "deal_h12", title: "Renewal | 2027" }, wonAt: new Date("2026-11-09T15:00:00Z") }, "UTC");
  const later = (latest: string, delivery: Omit<DeliveryInput, "start"> & { start?: boolean }, owner: Owner = brainOnly) =>
    composeOverview({ latest, template, headings: template.headings, first: false, front: "", status: w.status(), lines: {}, proposals: {}, owner, declined: new Set(), delivery: { start: true, ...delivery } });

  it("rewrites the brain's own lines there, keeps a person's, and says nothing yet once no deal is won", () => {
    const started = later(first().direct, { heading: "Delivery", lines: [won], startedUnder: null }).direct;
    const note = "- Kick-off booked for 1 Dec.";
    const withNote = started.replace(won, `${won}\n${note}`);
    const owner: Owner = (raw) => (lineBody(raw) === lineBody(note) ? "person" : "brain");
    const unwon = parsePage(later(withNote, { heading: "Delivery", lines: [], startedUnder: "Delivery" }, owner).direct).sections.at(-1)!;
    expect(unwon.lines.filter((l) => l.trim())).toEqual([EMPTY, note]);
  });

  it("finds its section under a heading a person renamed, and leaves one a person removed removed", () => {
    const started = later(first().direct, { heading: "Delivery", lines: [won], startedUnder: null }).direct;
    const renamed = started.replace("## Delivery", "## The work");
    const again = later(renamed, { heading: "Delivery", lines: [won], startedUnder: "Delivery" }).direct;
    expect(parsePage(again).sections.map((s) => s.heading).slice(-1)).toEqual(["The work"]);
    expect(again.split(won).length).toBe(2);
    const removed = started.slice(0, started.indexOf("## Delivery"));
    const kept = later(removed, { heading: "Delivery", lines: [won], startedUnder: "Delivery" });
    expect(kept.direct).not.toContain("## Delivery");
    expect(kept.missing).toEqual(["delivery"]);
  });

  it("never takes a model's claim that only starts like a won or deal line for one, in any section (review 3)", () => {
    const fakeWon = w.claim({ text: "Won in Fennec on 1 Jan 2026 by the old team.", cites: [call] });
    const fakeStage = w.claim({ text: "Stage in Fennec: they say it is signed.", cites: [call] });
    const page = first().direct.replace("## People", `${fakeWon}\n${fakeStage}\n\n## People`);
    const next = later(page, { heading: "Delivery", lines: [won], startedUnder: null }).direct;
    expect(parsePage(next).sections[0]!.lines).toEqual(expect.arrayContaining([fakeWon, fakeStage]));
    expect(parsePage(next).sections.at(-1)!.lines.filter((l) => l.trim())).toEqual([won]);
    expect(parsePage(next).sections.at(-1)!.heading).toBe("Delivery");
    const stage = w.stage({ deal: { id: "deal_h12", title: "Renewal" }, stage: "Signed", status: "won" });
    const withDeal = composeOverview({ latest: page, template, headings: template.headings, first: false, front: "", status: w.status(), lines: {}, proposals: {}, owner: brainOnly, declined: new Set(), deal: [stage] }).direct;
    expect(parsePage(withDeal).sections[0]!.lines).toEqual(expect.arrayContaining([stage, fakeWon, fakeStage]));
  });

  it("adopts only a section the brain started, or the template's own untouched copy; a person's section of that name is left alone (review 4)", () => {
    const page = first().direct;
    const mine = `${page}\n## Delivery\n\n- Our kick-off is on 1 Dec.\n`;
    const owner: Owner = (raw) => (lineBody(raw).startsWith("Our kick-off") ? "person" : "brain");
    const left = later(mine, { heading: "Delivery", lines: [won], startedUnder: null }, owner);
    expect(left.direct).toBe(mine.replace(/\n+$/, "\n"));
    expect(left.missing).toEqual(["delivery"]);
    // The template's own copy of the section, untouched: the brain's to fill.
    const copy = `${page}\n## Delivery\n\n${PLACEHOLDER}\n`;
    const filled = parsePage(later(copy, { heading: "Delivery", lines: [won], startedUnder: null }).direct).sections;
    expect(filled.filter((x) => x.heading === "Delivery")).toHaveLength(1);
    expect(filled.at(-1)!.lines.filter((l) => l.trim())).toEqual([won]);
    // No heading to use (the seven hold it): nothing is added.
    expect(later(page, { heading: null, lines: [won], startedUnder: null }).direct).toBe(page);
  });

  it("starts Delivery in a page a person made from the eight-section starter, after runs with no won deal left its copy alone (second review)", () => {
    const copy = `${first().direct}\n## Delivery\n\n${PLACEHOLDER}\n`;
    // No won deal yet (or the stage hidden): a section the brain never started is left exactly as it is.
    const quiet = later(copy, { heading: "Delivery", lines: [], startedUnder: null });
    expect(quiet.direct).toBe(copy.replace(/\n+$/, "\n"));
    expect(quiet.missing).toEqual([]);
    // Then a deal is won: the template's copy is still the brain's to fill.
    const won1 = later(quiet.direct, { heading: "Delivery", lines: [won], startedUnder: null });
    expect(won1.missing).toEqual([]);
    expect(parsePage(won1.direct).sections.at(-1)!.lines.filter((l) => l.trim())).toEqual([won]);
  });
});

