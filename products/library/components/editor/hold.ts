import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

/** A key that would change the doc: a character, Enter, Backspace, Delete, Tab, or undo, redo, cut, paste. */
function writesDoc(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey) return /^(z|y|x|v)$/i.test(event.key);
  return event.key.length === 1 || ["Enter", "Backspace", "Delete", "Tab"].includes(event.key);
}

/**
 * Holds a live editor still while `held()` answers true, read as it happens (a ref, so no editor is rebuilt). The
 * editor looks the same but is not editable, so nothing can focus into it; its keys, input, paste, drop and cut are
 * swallowed (undo and redo too, which write to the doc without a transaction of ours), and any change that is not the
 * page's own sync (other people's edits arrive with the y-sync meta) is refused. ProseMirror reads `editable` as the
 * view updates, so whoever lets go calls the `release` it was handed, and the view is told at once.
 *
 * `name` keys the plugin: one editor can carry more than one hold (suggest mode's, and the page's own until it arrives).
 */
export function holdWhile(name: string, held: () => boolean, onRelease?: (release: () => void) => () => void): Extension {
  const key = new PluginKey(name);
  return Extension.create({
    name,
    priority: 1000,
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key,
          filterTransaction: (tr) => !(held() && tr.docChanged && !tr.getMeta(ySyncPluginKey)),
          view: (view: EditorView) => {
            const stop = onRelease?.(() => !view.isDestroyed && view.setProps({}));
            return { destroy: () => stop?.() };
          },
          props: {
            editable: () => !held(),
            handleKeyDown: (_view, event) => held() && writesDoc(event),
            handleTextInput: () => held(),
            handlePaste: () => held(),
            handleDrop: () => held(),
            handleDOMEvents: {
              beforeinput: (_view, event) => {
                if (!held()) return false;
                event.preventDefault();
                return true;
              },
            },
          },
        }),
      ];
    },
  });
}
