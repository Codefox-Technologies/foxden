// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { Collaboration } from "@tiptap/extension-collaboration";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { documentExtensions } from "../editor/extensions";
import { applyMarkdownToYDoc, markdownToDoc, markdownToYDoc, schema, yDocToMarkdown } from "./codec";

// The server writes Y.Docs with the codec; the browser edits them through TipTap's Collaboration
// extension. Both go through @tiptap/y-tiptap, and this is the proof that they agree: a doc the
// server built opens in the editor unchanged (the binding rewrites nothing), an edit made in the
// editor reads back on the server as markdown, and a server write reaches the editor.

const MD = `---
title: Binding
---

# Proposal

Text with **bold**, *italic*, ~~strike~~, \`code\`, a [link](https://example.com) and [[Pricing|a page]].
A wrapped line, <kbd>raw</kbd> HTML and ![an image](https://example.com/i.png).

- [ ] a task
  - [x] nested
- a bullet

1. one
2. two

> [!warning]
> A callout.

| Name | Count |
| :--- | ---: |
| a | 1 |

\`\`\`ts
const x = 1;
\`\`\`

<div>raw block</div>

---
`;

const editors: Editor[] = [];
afterEach(() => { editors.splice(0).forEach((e) => e.destroy()); });

function open(ydoc: Y.Doc): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    extensions: [...documentExtensions(), Collaboration.configure({ document: ydoc })],
  });
  editors.push(editor);
  return editor;
}

/** A browser replica of the server's doc, kept in step both ways. */
function replica(server: Y.Doc): Y.Doc {
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  client.on("update", (u: Uint8Array, origin) => { if (origin !== "server") Y.applyUpdate(server, u, "client"); });
  server.on("update", (u: Uint8Array, origin) => { if (origin !== "client") Y.applyUpdate(client, u, "server"); });
  return client;
}

describe("the server's Y.Doc and the editor's binding", () => {
  it("opens a server-built doc exactly as the codec reads it, without rewriting it", () => {
    const server = markdownToYDoc(MD);
    const client = replica(server);
    let updates = 0;
    client.on("update", () => updates++);
    const editor = open(client);
    // Two instances of one schema (the editor builds its own from the same extensions): compare as JSON.
    expect(editor.schema.spec.nodes.toString()).toBe(schema.spec.nodes.toString());
    expect(editor.state.doc.toJSON()).toEqual(markdownToDoc(MD).toJSON());
    expect(updates).toBe(0);
    expect(yDocToMarkdown(server)).toBe(MD);
  });

  it("reads an edit made in the editor back on the server as markdown", () => {
    const server = markdownToYDoc(MD);
    const editor = open(replica(server));
    // The end of the paragraph after the heading.
    let at = -1;
    editor.state.doc.descendants((node, pos) => {
      if (at < 0 && node.type.name === "paragraph" && node.textContent.startsWith("Text with")) at = pos + node.nodeSize - 1;
      return at < 0;
    });
    editor.commands.insertContentAt(at, " Added in the editor.");
    const after = yDocToMarkdown(server);
    expect(after).toBe(MD.replace("![an image](https://example.com/i.png).", "![an image](https://example.com/i.png). Added in the editor."));
  });

  it("brings a server write into the editor, keeping untouched blocks", () => {
    const server = markdownToYDoc(MD);
    const editor = open(replica(server));
    const heading = editor.view.dom.querySelector("h1");
    const next = MD.replace("1. one\n2. two", "1. one\n2. two\n3. three");
    applyMarkdownToYDoc(server, next);
    expect(editor.state.doc.toJSON()).toEqual(markdownToDoc(next).toJSON());
    expect(editor.view.dom.querySelector("h1")).toBe(heading);
  });
});
