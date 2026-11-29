// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { documentExtensions } from "@/lib/editor/extensions";
import { BlockKeys, suggestionMenu } from "./behaviour";

// In a table cell Enter moves to the cell below (BlockKeys). With the `/` or `[[` menu open it went down a row too, so
// `[[B-Beta` stayed plain text and `/Image` did nothing: the menu must have Enter first.
const editors: Editor[] = [];
afterEach(() => { editors.splice(0).forEach((e) => e.destroy()); });

function open() {
  const chosen: string[] = [];
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [
      ...documentExtensions(),
      BlockKeys,
      suggestionMenu<string>("slashMenu", { char: "/", items: () => ["Image"], choose: (_e, _r, item) => chosen.push(item), onChange: () => {} }),
    ],
    content: "<table><tr><th>a</th></tr><tr><td>b</td></tr></table>",
  });
  editors.push(editor);
  return { editor, chosen };
}

const enter = (editor: Editor) =>
  editor.view.someProp("handleKeyDown", (f) => f(editor.view, new KeyboardEvent("keydown", { key: "Enter" }))) ?? false;

/** The position at the end of the cell holding `text`. */
function endOf(editor: Editor, text: string): number {
  let at = -1;
  editor.state.doc.descendants((node, pos) => { if (node.isText && node.text === text) at = pos + node.nodeSize; });
  return at;
}

describe("Enter in a table cell", () => {
  it("chooses from an open suggestion menu instead of moving down", async () => {
    const { editor, chosen } = open();
    editor.chain().focus().setTextSelection(endOf(editor, "a")).insertContent(" /Im").run();
    await new Promise((r) => setTimeout(r, 0));
    const before = editor.state.selection.from;
    expect(enter(editor)).toBe(true);
    expect(chosen).toEqual(["Image"]);
    expect(editor.state.selection.from).toBe(before);
  });

  it("still moves to the cell below with no menu open", () => {
    const { editor } = open();
    editor.commands.setTextSelection(endOf(editor, "a"));
    expect(enter(editor)).toBe(true);
    expect(editor.state.selection.from).toBe(endOf(editor, "b"));
  });
});
