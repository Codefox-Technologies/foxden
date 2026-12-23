/**
 * Chosen with the pointer it is a node selection; with the keyboard, a range that holds the image and
 * nothing else. Both count, so the image's tools come up for either and the text tools for neither.
 */
import { NodeSelection, type EditorState } from "@tiptap/pm/state";

export function selectedImage(state: EditorState): { at: number; attrs: Record<string, unknown> } | null {
  const { selection } = state;
  if (selection instanceof NodeSelection) return selection.node.type.name === "image" ? { at: selection.from, attrs: selection.node.attrs } : null;
  if (selection.empty || selection.to - selection.from !== 1) return null;
  const node = state.doc.nodeAt(selection.from);
  return node?.type.name === "image" ? { at: selection.from, attrs: node.attrs } : null;
}
