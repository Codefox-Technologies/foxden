/**
 * A text thread's live positions (design §6.8: "while a doc is live, the anchor is a Yjs relative position
 * and moves with the text"): its start and end as Yjs relative positions on the `default` fragment, base64
 * encoded, made and read through the same binding the editor uses (@tiptap/y-tiptap), so the server and
 * the browser agree on them. The browser's mapping is its editor binding's; the server's is
 * `initProseMirrorDoc`'s. No database, no DOM.
 *
 * Positions are a hint, never the truth: a reader keeps them only while the text between them still
 * equals the thread's quote (`passageAt`), and otherwise finds the quote again (./quote.ts).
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

/** A live doc as threads are placed in it: its fragment, its ProseMirror reading and the binding's mapping, and its plain text. */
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
 * The positions of the characters [start, end) of `live`'s plain text. The end keeps to the passage's last
 * character, so typing just after it stays outside; the start keeps to its first, so typing just before it
 * does too (the binding's own position keeps to the character before, which would take that typing in).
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

/**
 * The characters [start, end) a thread's positions hold in `live` now, when the text between them is
 * still exactly its quote; null otherwise (a position that no longer resolves, a passage typed over).
 */
export function passageAt(live: LiveText, positions: { start: string; end: string }, quote: string): { start: number; end: number } | null {
  const range = heldBy(live, positions);
  return range && live.plain.text.slice(range.start, range.end) === quote ? range : null;
}

/**
 * The characters [start, end) between a thread's positions in `live` now, whatever they say, or null when
 * the positions no longer resolve or hold nothing. A live page draws a thread here as people type in it,
 * as a clash's passage is drawn; the version cut decides whether it still holds its quote.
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
