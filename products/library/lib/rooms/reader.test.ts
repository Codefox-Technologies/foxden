/**
 * Reader fields (./reader.ts): what a doc's `{first name}` and the rest become for one reader, for a reader nobody
 * named, and for a share link's page, which has no reader at all.
 */
import { describe, expect, it } from "vitest";
import { fillDoc, fillNote, fillText, NO_READER, readerFields } from "./reader";

const ana = readerFields({ name: "Ana Client", email: "ana@clientco.test", company: null }, null);

describe("reader fields", () => {
  it("fills each field for a reader, and takes out one with no value with the space before it", () => {
    expect(fillText("Hello {first name}, this is for {company}.", ana)).toBe("Hello Ana, this is for.");
    expect(fillText("Hello {First Name} {last name}", ana)).toBe("Hello Ana Client");
    expect(fillText("Hello {first name}, this is our proposal", NO_READER)).toBe("Hello, this is our proposal");
  });

  it("leaves a name that is no field as it was written", () => {
    expect(fillText("Terms for {deal}", NO_READER)).toBe("Terms for {deal}");
  });

  it("fills a delivered doc's text nodes, and a share link's page takes every field out", () => {
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello {first name}, here is the proposal." }] }] };
    expect(fillDoc(doc, NO_READER)).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello, here is the proposal." }] }] });
    expect(fillDoc(doc, ana)).toEqual({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Hello Ana, here is the proposal." }] }] });
  });

  it("a welcome note loses a field at the start of a line with the comma after it", () => {
    expect(fillNote("{first name}, here is what we discussed.", NO_READER)).toBe("here is what we discussed.");
  });
});
