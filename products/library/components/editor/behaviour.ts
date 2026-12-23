import { Extension, type Editor, type Range } from "@tiptap/core";
import { DOMSerializer, type Mark, type Node as PMNode } from "@tiptap/pm/model";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { addRowAfter, cellAround, TableMap } from "@tiptap/pm/tables";
import { Suggestion, type SuggestionKeyDownProps, type SuggestionProps } from "@tiptap/suggestion";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type NodeView } from "@tiptap/pm/view";
import { pageAddress } from "@/lib/links/href";
import { closedLink, mayNameRecord, paintSuiteLink, type RecordView, type SuiteLinks } from "@/components/suite/SuiteLink";

export interface MenuState<T> {
  items: T[];
  query: string;
  selected: number;
  rect: DOMRect | null;
  choose: (index: number) => void;
}

export function suggestionMenu<T>(name: string, options: {
  char: string;
  allowSpaces?: boolean;
  /** `signal` aborts when a newer query replaces this one. */
  items: (query: string, signal?: AbortSignal) => T[] | Promise<T[]>;
  choose: (editor: Editor, range: Range, item: T) => void;
  onChange: (state: MenuState<T> | null) => void;
}) {
  return Extension.create({
    name,
    // Above BlockKeys, so an open menu's Enter, Tab and arrows are its own in a table cell too (where Enter moves down).
    priority: 300,
    addProseMirrorPlugins() {
      let props: SuggestionProps<T, T> | null = null;
      let selected = 0;
      const publish = () => {
        if (!props || props.items.length === 0) { options.onChange(null); return; }
        const current = props;
        options.onChange({
          items: current.items,
          query: current.query,
          selected,
          rect: current.clientRect?.() ?? null,
          choose: (index) => { const item = current.items[index]; if (item !== undefined) current.command(item); },
        });
      };
      return [Suggestion<T, T>({
        editor: this.editor,
        pluginKey: new PluginKey(name),
        char: options.char,
        allowSpaces: options.allowSpaces ?? false,
        items: ({ query, signal }) => options.items(query, signal),
        command: ({ editor, range, props: item }) => options.choose(editor, range, item),
        render: () => ({
          onStart: (p) => { props = p; selected = 0; publish(); },
          onUpdate: (p) => { props = p; selected = Math.min(selected, Math.max(0, p.items.length - 1)); publish(); },
          onExit: () => { props = null; options.onChange(null); },
          onKeyDown: ({ event }: SuggestionKeyDownProps) => {
            if (!props || props.items.length === 0) return false;
            const count = props.items.length;
            if (event.key === "ArrowDown") { selected = (selected + 1) % count; publish(); return true; }
            if (event.key === "ArrowUp") { selected = (selected + count - 1) % count; publish(); return true; }
            if (event.key === "Enter" || event.key === "Tab") { props.command(props.items[selected]!); return true; }
            if (event.key === "Escape") { props = null; options.onChange(null); return true; }
            return false;
          },
        }),
      })];
    },
  });
}

const ITEMS = new Set(["listItem", "taskItem"]);

/** Moves the block at the cursor (the innermost list item, else the top-level block) past its neighbour. */
function moveBlock(state: EditorState, dir: -1 | 1, dispatch?: (tr: Transaction) => void): boolean {
  const { $from, from } = state.selection;
  let depth = 1;
  for (let d = $from.depth; d > 1; d--) if (ITEMS.has($from.node(d).type.name)) { depth = d; break; }
  if ($from.depth < depth) return false;
  const node = $from.node(depth);
  const parent = $from.node(depth - 1);
  const index = $from.index(depth - 1);
  const sibling = parent.maybeChild(index + dir);
  if (!sibling || sibling.type.name === "frontmatter" || node.type.name === "frontmatter") return false;
  if (!dispatch) return true;
  const start = $from.before(depth);
  // Blank lines before it belonged to where it stood.
  const moved = node.type.spec.attrs?.gap ? node.type.create({ ...node.attrs, gap: null }, node.content, node.marks) : node;
  const tr = state.tr.delete(start, start + node.nodeSize);
  const at = dir < 0 ? start - sibling.nodeSize : start + sibling.nodeSize;
  tr.insert(at, moved);
  tr.setSelection(TextSelection.create(tr.doc, at + (from - start)));
  dispatch(tr.scrollIntoView());
  return true;
}

function cellOf(state: EditorState) {
  const $cell = cellAround(state.selection.$from);
  return $cell ? { $cell, table: $cell.node(-1), tableStart: $cell.start(-1) } : null;
}

/** Enter in a cell goes to the cell below (a new row past the last), as a cell holds one line. */
function cellBelow(editor: Editor): boolean {
  const found = cellOf(editor.state);
  if (!found) return false;
  const { $cell, table, tableStart } = found;
  const map = TableMap.get(table);
  const rect = map.findCell($cell.pos - tableStart);
  if (rect.bottom >= map.height) {
    addRowAfter(editor.state, editor.view.dispatch);
    return cellBelow(editor) || true;
  }
  const below = tableStart + map.map[rect.bottom * map.width + rect.left]!;
  const cell = editor.state.doc.nodeAt(below)!;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, below + cell.nodeSize - 1)).scrollIntoView());
  return true;
}

function taskAt(state: EditorState): { pos: number; node: PMNode } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === "taskItem") return { pos: $from.before(d), node: $from.node(d) };
  return null;
}

/** Only with words selected or the cursor in a link. Otherwise Ctrl K is left to the suite's palette. */
export function linkKeyTakes(state: EditorState): boolean {
  if (!state.selection.empty) return true;
  const link = state.schema.marks.link;
  return !!link && !!link.isInSet(state.storedMarks ?? state.selection.$from.marks());
}

export const BlockKeys = Extension.create<{ onLink: () => void }>({
  name: "blockKeys",
  priority: 200,
  addOptions: () => ({ onLink: () => {} }),
  addKeyboardShortcuts() {
    const inCell = () => cellOf(this.editor.state) !== null;
    return {
      "Mod-Shift-ArrowUp": () => moveBlock(this.editor.state, -1, this.editor.view.dispatch),
      "Mod-Shift-ArrowDown": () => moveBlock(this.editor.state, 1, this.editor.view.dispatch),
      "Mod-k": () => {
        if (!linkKeyTakes(this.editor.state)) return false;
        this.options.onLink();
        return true;
      },
      "Mod-Enter": () => {
        if (inCell()) return true;
        const task = taskAt(this.editor.state);
        if (!task) return false;
        this.editor.view.dispatch(this.editor.state.tr.setNodeAttribute(task.pos, "checked", !task.node.attrs.checked));
        return true;
      },
      Enter: () => cellBelow(this.editor),
      "Shift-Enter": () => inCell(),
    };
  },
});

/**
 * Reads a click's selection into the editor at once. The browser tells ProseMirror about it a task after
 * the mouseup, and a transaction in between (others' carets redrawing) would write the old selection back
 * over the click.
 */
export const ClickSelection = Extension.create({
  name: "clickSelection",
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        handleDOMEvents: {
          mouseup: (view) => {
            const sel = (view.root as Document).getSelection?.();
            if (!sel?.anchorNode || !sel.focusNode || !view.dom.contains(sel.anchorNode) || !view.dom.contains(sel.focusNode)) return false;
            try {
              const { doc, selection } = view.state;
              const anchor = view.posAtDOM(sel.anchorNode, sel.anchorOffset);
              const head = view.posAtDOM(sel.focusNode, sel.focusOffset);
              if (anchor !== selection.anchor || head !== selection.head)
                view.dispatch(view.state.tr.setSelection(TextSelection.between(doc.resolve(anchor), doc.resolve(head))));
            } catch {
              // A position ProseMirror cannot map (a widget's inside): its own selectionchange handling applies.
            }
            return false;
          },
        },
      },
    })];
  },
});

/**
 * The summary's clicks and keys are its own, never the editor's: Enter there opens the panel rather than
 * splitting a block.
 */
export const PropertiesPanel = Extension.create({
  name: "propertiesPanel",
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        nodeViews: {
          frontmatter: (node) => {
            const { dom } = DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node));
            return {
              dom,
              stopEvent: (event) => event.target instanceof Element && event.target.closest("summary") !== null,
              ignoreMutation: () => true,
            };
          },
        },
      },
    })];
  },
});

/**
 * By TipTap's key names (`Mod-Shift-m`), each answering whether it handled the key. The names are read as
 * the editor is made; the handler is always the page's current one.
 */
export type EditorKeys = Record<string, (editor: Editor) => boolean>;

export const PageKeys = Extension.create<{ names: string[]; run: (name: string, editor: Editor) => boolean }>({
  name: "pageKeys",
  addOptions() {
    return { names: [], run: () => false };
  },
  addKeyboardShortcuts() {
    return Object.fromEntries(this.options.names.map((name) => [name, () => this.options.run(name, this.editor)]));
  },
});

/**
 * A node view on the existing `pageLink` node, so the schema and the markdown are untouched. A link with
 * no prefix gets no view at all.
 */
export const SuiteLinkViews = Extension.create<{
  links: SuiteLinks | null;
  onCard: (chip: HTMLElement, view: RecordView) => void;
  onChoose: (pos: number, node: PMNode) => void;
}>({
  name: "suiteLinkViews",
  addOptions: () => ({ links: null, onCard: () => {}, onChoose: () => {} }),
  addProseMirrorPlugins() {
    const { links, onCard, onChoose } = this.options;
    const editor = this.editor;
    if (!links) return [];
    return [new Plugin({
      props: {
        nodeViews: {
          pageLink: (node, _view, getPos) => {
            if (!mayNameRecord(String(node.attrs.target))) return null as unknown as NodeView;
            const { dom } = DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node)) as { dom: HTMLElement };
            let current = node;
            const paint = () => {
              const target = String(current.attrs.target);
              paintSuiteLink(dom, { target, label: (current.attrs.label as string | null) ?? null }, links.view(target), {
                onCard,
                onChoose: editor.isEditable
                  ? () => {
                      const pos = getPos();
                      if (typeof pos === "number") onChoose(pos, current);
                    }
                  : undefined,
              });
            };
            paint();
            const unsubscribe = links.subscribe(paint);
            return {
              dom,
              update: (next) => {
                if (next.type !== current.type || !mayNameRecord(String(next.attrs.target))) return false;
                current = next;
                paint();
                return true;
              },
              stopEvent: (event) => event.target instanceof Element && event.target.closest("a, button") !== null,
              ignoreMutation: () => true,
              destroy: unsubscribe,
            };
          },
        },
      },
    })];
  },
});

/**
 * The words of a link to a page this person may not open are not drawn: `closedLink` stands in their
 * place. The doc keeps them.
 */
export const ClosedAddresses = Extension.create<{ links: SuiteLinks | null }>({
  name: "closedAddresses",
  addOptions: () => ({ links: null }),
  addProseMirrorPlugins() {
    const { links } = this.options;
    if (!links) return [];
    const drawn = (doc: PMNode): DecorationSet => {
      if (!links.anyClosed) return DecorationSet.empty;
      const out: Decoration[] = [];
      let last: { mark: Mark; to: number } | null = null;
      doc.descendants((node, pos) => {
        const mark = node.marks.find((m) => m.type.name === "link");
        const address = mark && pageAddress(String(mark.attrs.href));
        if (!mark || !address || !links.isClosed(address)) return;
        // A link over words of two styles is two runs of text and one link: said once.
        if (last?.to !== pos || !last.mark.eq(mark)) {
          out.push(Decoration.widget(pos, closedLink, { side: -1, marks: [], key: `closed-${address}` }));
        }
        out.push(Decoration.inline(pos, pos + node.nodeSize, { style: "display: none", "data-closed-link": "" }));
        last = { mark, to: pos + node.nodeSize };
      });
      return DecorationSet.create(doc, out);
    };
    const key = new PluginKey<DecorationSet>("closedAddresses");
    return [new Plugin({
      key,
      state: { init: (_config, state) => drawn(state.doc), apply: (tr, was) => (tr.docChanged || tr.getMeta(key) ? drawn(tr.doc) : was) },
      props: { decorations: (state) => key.getState(state) },
      view: (view) => ({ destroy: links.subscribe(() => view.dispatch(view.state.tr.setMeta(key, true))) }),
    })];
  },
});
