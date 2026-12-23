import { describe, expect, it } from "vitest";
import { linkWords, shownProperties } from "./properties";

describe("a link drawn outside the doc", () => {
  it("reads as the writer's words, never the code", () => {
    expect(linkWords("[[arctic:meeting/m_d3e000000004|Cold room proposal]]")).toBe("Cold room proposal");
    expect(linkWords('decided-in: "[[clients:Kick-off]]"')).toBe('decided-in: "Kick-off"');
    expect(linkWords("See [[arctic:meeting/m_d3e000000004]].")).toBe("See linked meeting.");
    expect(linkWords("See arctic:meeting/m_d3e000000004.")).toBe("See linked meeting.");
    expect(linkWords("Nothing linked here.")).toBe("Nothing linked here.");
  });

  it("never says the name of a page the reader may not open", () => {
    const closed = new Set(["clients:Kick-off", "/p/pge_0123456789abcdef"]);
    expect(linkWords("See [[clients:Kick-off|the first call]] and [[clients:Plan]].", closed)).toBe("See A page you can't open and Plan.");
    expect(linkWords("See [Kick-off](/p/pge_0123456789abcdef#dates).", closed)).toBe("See A page you can't open.");
    expect(linkWords('[Kick-off](</p/pge_0123456789abcdef>), [Kick-off](/p/pge_0123456789abcdef "Kick-off")', closed)).toBe("A page you can't open, A page you can't open");
  });

  it("is worded so in a property's value", () => {
    const rows = shownProperties('---\nmeeting: "[[arctic:meeting/m_d3e000000004|Cold room proposal]]"\n---', { title: "Notes" });
    expect(rows).toEqual([{ key: "meeting", label: "Meeting", value: "Cold room proposal" }]);
  });
});
