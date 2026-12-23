/**
 * A thread's start and end as Yjs relative positions on the `default` fragment, read through the same
 * binding the editor uses (@tiptap/y-tiptap), so the server and the browser agree. No database, no DOM.
 * Positions are a hint, never the truth: kept only while the text between them still equals the quote
 * (`passageAt`).
 */
import type { Node } from "@tiptap/pm/model";
import { absolutePositionToRelativePosition, initProseMirrorDoc, relativePositionToAbsolutePosition, type ProsemirrorMapping } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { schema, YDOC_FRAGMENT } from "@/lib/doc/codec";
import { offsetsOf, plainText, rangeOf, type PlainText } from "./quote";

const toBase64 = (bytes: Uint8Array) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};
const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export interface LiveText {
  ydoc: Y.Doc;
  fragment: Y.XmlFragment;
  doc: Node;
  mapping: ProsemirrorMapping;
  plain: PlainText;
}

/** The server's reading of a live doc (the browser reads its editor's). Null when the fragment is not a doc the codec reads. */
export function liveText(ydoc: Y.Doc): LiveText | null {
  const fragment = ydoc.getXmlFragment(YDOC_FRAGMENT);
  try {
    const { doc, mapping } = initProseMirrorDoc(fragment, schema);
    return { ydoc, fragment, doc, mapping, plain: plainText(doc) };
  } catch {
    return null;
  }
}

/** Whether a string decodes as a relative position: what the server accepts from a browser. */
export function isPosition(b64: unknown): b64 is string {
  if (typeof b64 !== "string" || b64.length < 1 || b64.length > 200) return false;
  try {
    Y.decodeRelativePosition(fromBase64(b64));
    return true;
  } catch {
    return false;
  }
}

/**
 * The end keeps to the passage's last character and the start to its first, so typing just outside either
 * stays outside. The binding's own position keeps to the character before, which would take that typing
 * in.
 */
export function positionsFor(live: Pick<LiveText, "fragment" | "mapping" | "plain">, start: number, end: number): { start: string; end: string } {
  const { from, to } = rangeOf(live.plain, start, end);
  const rel = (pos: number) => absolutePositionToRelativePosition(pos, live.fragment, live.mapping);
  let first = rel(from);
  const doc = live.fragment.doc;
  const abs = doc ? Y.createAbsolutePositionFromRelativePosition(first, doc) : null;
  if (abs && abs.type instanceof Y.XmlText && abs.index < abs.type.length) first = Y.createRelativePositionFromTypeIndex(abs.type, abs.index, 0);
  const enc = (r: Y.RelativePosition) => toBase64(Y.encodeRelativePosition(r));
  return { start: enc(first), end: enc(rel(to)) };
}

/** Null when the text between them is no longer exactly the quote, or a position no longer resolves. */
export function passageAt(live: LiveText, positions: { start: string; end: string }, quote: string): { start: number; end: number } | null {
  const range = heldBy(live, positions);
  return range && live.plain.text.slice(range.start, range.end) === quote ? range : null;
}

/**
 * Whatever they say, or null when they no longer resolve or hold nothing. A live page draws a thread here
 * as people type in it; the version cut decides whether it still holds its quote.
 */
export function heldBy(live: LiveText, positions: { start: string; end: string }): { start: number; end: number } | null {
  try {
    const at = (b64: string) => relativePositionToAbsolutePosition(live.ydoc, live.fragment, Y.decodeRelativePosition(fromBase64(b64)), live.mapping);
    const from = at(positions.start);
    const to = at(positions.end);
    if (from === null || to === null || to <= from) return null;
    return offsetsOf(live.plain, from, to);
  } catch {
    return null;
  }
}
