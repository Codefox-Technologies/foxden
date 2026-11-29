/**
 * The image that is selected in a page being edited, and where. Chosen with the pointer it is a node selection;
 * chosen with the keyboard (Shift and an arrow over it) it is a range that holds the image and nothing else. Both
 * count, so the image's tools (its width and its alt text, components/editor/PageEditor.tsx) come up for either, and
 * the tools for selected text stay away from a selection that is only an image.
 */
import { NodeSelection, type EditorState } from "@tiptap/pm/state";

export function selectedImage(state: EditorState): { at: number; attrs: Record<string, unknown> } | null {
  const { selection } = state;
  if (selection instanceof NodeSelection) return selection.node.type.name === "image" ? { at: selection.from, attrs: selection.node.attrs } : null;
  if (selection.empty || selection.to - selection.from !== 1) return null;
  const node = state.doc.nodeAt(selection.from);
  return node?.type.name === "image" ? { at: selection.from, attrs: node.attrs } : null;
}
