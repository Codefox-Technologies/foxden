import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

function writesDoc(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey) return /^(z|y|x|v)$/i.test(event.key);
  return event.key.length === 1 || ["Enter", "Backspace", "Delete", "Tab"].includes(event.key);
}

/**
 * Holds a live editor still while `held()` answers true (a ref, so no editor is rebuilt). Its input is
 * swallowed (undo and redo too, which write to the doc without a transaction of ours) and any change but
 * the page's own sync is refused. ProseMirror reads `editable` only as the view updates, so whoever lets
 * go must call `release`. `name` keys the plugin: one editor can carry more than one hold.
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
