import { describe, expect, it } from "vitest";
import { Schema } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { linkKeyTakes } from "./behaviour";

const schema = new Schema({
  nodes: { doc: { content: "paragraph+" }, paragraph: { content: "text*" }, text: {} },
  marks: { link: { attrs: { href: {} } } },
});
const doc = schema.node("doc", null, [schema.node("paragraph", null, [schema.text("see "), schema.text("the plan", [schema.mark("link", { href: "/p/x" })]), schema.text(" here")])]);
const at = (from: number, to = from) => EditorState.create({ doc, selection: TextSelection.create(doc, from, to) });

// Ctrl K opens search on every screen (the search page and the docs say "anywhere"); in a page being written it opened
// the link box instead, whatever was selected.
describe("linkKeyTakes: when Ctrl K is the editor's", () => {
  it("is not, with nothing selected outside a link: the palette opens", () => {
    expect(linkKeyTakes(at(2))).toBe(false);
  });

  it("is, with words selected to link", () => {
    expect(linkKeyTakes(at(1, 4))).toBe(true);
  });

  it("is, with the cursor inside a link to change", () => {
    expect(linkKeyTakes(at(8))).toBe(true);
  });
});
