import { describe, expect, it } from "vitest";
import { csvCell, buildCsv, csvHeaders, headerLabel } from "./csv";

describe("csv", () => {
  it("neutralises formula leaders and quotes everything", () => {
    // "\rx" is dropped from this list: csvCell strips CR/NUL before checking
    // the leader, so a CR-led cell never reaches the leader check at all —
    // testing it here would just be testing the strip, not the neutralisation.
    for (const bad of ["=1+1", "+1+cmd|' /C calc'!A0", "-2+HYPERLINK(\"x\")", "@SUM", "\tx", "- note"]) expect(csvCell(bad).startsWith('"\'')).toBe(true);
    // The suite's one exemption (`@codefox/shared/files/csv.ts`): a plain number holds no letter, so it can
    // call or reference nothing, and an exported phone answer keeps no stray apostrophe.
    for (const number of ["+1", "-1", "+971501234567", "+44 20 7946 0958"]) expect(csvCell(number)).toBe(`"${number}"`);
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("a\0b")).toBe('"ab"');
    expect(csvCell(null)).toBe('""');
  });

  it("builds a BOM-prefixed sheet with one column per key and the metadata columns", () => {
    const definition = {
      fields: [
        { id: "n", key: "name", type: "short_text", label: "Name" },
        { id: "m", key: "tags", type: "multi_select", label: "Tags", options: [{ id: "a", label: "Alpha" }, { id: "b", label: "Beta" }] },
        { id: "ad", key: "addr", type: "address", label: "Address" },
        { id: "sat", key: "sat", type: "matrix", label: "Satisfaction", rows: [{ id: "row1", label: "Row 1" }], columns: [{ id: "yes", label: "Yes" }] },
        { id: "ok", key: "ok", type: "yes_no", label: "OK?" },
      ],
    } as never;
    const out = buildCsv(definition, [{
      responseId: "rsp_1",
      submittedAt: "2026-08-20T10:00:00.000Z",
      status: "submitted",
      verifiedEmail: null,
      utm: { utm_source: "x" },
      durationMs: 1200,
      version: 1,
      suspectedSpam: false,
      testMode: true,
      answers: { n: "=HYPERLINK(1)", m: ["a", "b"], ad: { line1: "1 Main", city: "Dubai", country: "AE" }, sat: { row1: "yes" }, ok: false },
    }]);
    expect(out.startsWith("\uFEFF")).toBe(true);
    // The BOM has no separator of its own before the header — it's the
    // very first character of `out` — so it must be sliced off before
    // splitting into lines, otherwise it stays glued to `header`.
    const [header, row] = out.slice(1).split("\r\n");
    expect(header).toBe('"Name","Tags","Address: line 1","Address: line 2","Address: city","Address: region","Address: postal code","Address: country","Satisfaction: Row 1","OK?","Submitted at","Status","Verified email","UTM source","UTM medium","UTM campaign","UTM term","UTM content","Duration (seconds)","Version","Suspected spam","Test response","Response ID"');
    expect(row).toContain('"Yes","No","2026-08-20T10:00:00.000Z","Submitted"');
    expect(row).toContain('"1","1","No","Yes","rsp_1"'); // 1200 ms is 1 second
    expect(row).toContain('"Alpha; Beta"');
    expect(row).toContain('"\'=HYPERLINK(1)"');
    expect(row).toContain('"Dubai"');
    expect(row).toContain('"Yes"');
  });

  it("labels headers by question, appending the key when two read the same, a piped token shown as …", () => {
    expect(csvHeaders([
      { id: "a", key: "first", type: "short_text", label: "Name" },
      { id: "b", key: "second", type: "short_text", label: "Name" },
      { id: "c", key: "score", type: "number", label: "Why @{field.first|that}?" },
      { id: "d", key: "intro", type: "statement", label: "Hello" },
    ] as never)).toEqual(["Name (first)", "Name (second)", "Why …?"]);
  });

  it("never heads a column with a piping fallback word, in the CSV or the Responses list", () => {
    expect(headerLabel({ key: "why", label: "What led you to a @{field.score|chosen} score?" })).toBe("What led you to a … score?");
    expect(headerLabel({ key: "why", label: "@{hidden.utm_source}" })).toBe("…");
    expect(headerLabel({ key: "why", label: "  " })).toBe("why");
  });

  it("exports a signature as its signed download link, never the bare file id, and an address in written order", () => {
    const definition = {
      fields: [
        { id: "sig", key: "sig", type: "signature", label: "Sign" },
        { id: "ad", key: "addr", type: "address", label: "Address" },
      ],
    } as never;
    const row = (answers: Record<string, unknown>) => buildCsv(definition, [{
      responseId: "rsp_3", submittedAt: null, status: "submitted", verifiedEmail: null, utm: {},
      durationMs: null, version: 1, suspectedSpam: false, testMode: false, answers,
    }]).split("\r\n")[1];
    const address = { city: "Dubai", line1: "1 Main St", postal: "00000", country: "AE" };
    const linked = row({ sig: { fileId: "fil_1", mode: "draw", url: "https://forms.example/api/files/fil_1?exp=1&sig=x" }, ad: address });
    expect(linked.startsWith('"https://forms.example/api/files/fil_1?exp=1&sig=x","1 Main St","","Dubai","","00000","AE"')).toBe(true);
    const bare = row({ sig: { fileId: "fil_1", mode: "draw" } });
    expect(bare.startsWith('"Signed",')).toBe(true);
    expect(bare).not.toContain("fil_1");
  });

  it("exports an older text answer to a field since retyped to file_upload, instead of failing the sheet", () => {
    const definition = { fields: [{ id: "f1", key: "q", type: "file_upload", label: "Q" }] } as never;
    const row = (answers: Record<string, unknown>) => buildCsv(definition, [{
      responseId: "rsp_4", submittedAt: null, status: "submitted", verifiedEmail: null, utm: {},
      durationMs: null, version: 1, suspectedSpam: false, testMode: false, answers,
    }]).split("\r\n")[1];
    expect(row({ f1: "hello" }).startsWith('"hello",')).toBe(true);
    expect(row({ f1: ["a.txt", "b.txt"] }).startsWith('"a.txt;b.txt",')).toBe(true);
  });

  it("leaves a sub-second duration empty, as the response page shows it unknown", () => {
    const out = buildCsv({ fields: [] } as never, [{
      responseId: "rsp_2", submittedAt: null, status: "edited", verifiedEmail: null, utm: {},
      durationMs: 20, version: 1, suspectedSpam: false, testMode: false, answers: {},
    }]);
    expect(out.split("\r\n")[1]).toBe('"","Edited","","","","","","","","1","No","No","rsp_2"');
  });
});
