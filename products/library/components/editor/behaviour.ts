/**
 * The editor's behaviour beyond the schema (lib/editor/extensions.ts): the `/` menu, the `[[`
 * page picker and the `@` people picker (TipTap suggestions, drawn in React by PageEditor), moving blocks from the
 * keyboard, the to-do shortcuts, keys in a table cell, which holds one line, the page's own
 * shortcuts (`PageKeys`: what a page hands its editor, such as a comment's Cmd/Ctrl+Shift+M), and how a `[[link]]`
 * into Fennec, Arctic or Corsac is drawn (`SuiteLinkViews`).
 */
import { Extension, type Editor, type Range } from "@tiptap/core";
import { DOMSerializer, type Node as PMNode } from "@tiptap/pm/model";
import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { addRowAfter, cellAround, TableMap } from "@tiptap/pm/tables";
import { Suggestion, type SuggestionKeyDownProps, type SuggestionProps } from "@tiptap/suggestion";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { NodeView } from "@tiptap/pm/view";
import { mayNameRecord, paintSuiteLink, type RecordView, type SuiteLinks } from "@/components/suite/SuiteLink";

/** What a suggestion menu shows; PageEditor draws it. */
export interface MenuState<T> {
  items: T[];
  /** What was typed after the trigger. */
  query: string;
  selected: number;
  rect: DOMRect | null;
  choose: (index: number) => void;
}

/** A `char`-triggered menu whose items come from `items` and whose state goes to `onChange`. */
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
export function moveBlock(state: EditorState, dir: -1 | 1, dispatch?: (tr: Transaction) => void): boolean {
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

/** The task item at the cursor, if any. */
function taskAt(state: EditorState): { pos: number; node: PMNode } | null {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === "taskItem") return { pos: $from.before(d), node: $from.node(d) };
  return null;
}

/**
 * Whether Ctrl K (⌘ K) is the editor's: words are selected to link, or the cursor is in a link to change. Otherwise
 * it is left to the suite's palette, which it opens on every other screen (search, Help, the docs say so).
 */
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
      // Notion's way to tick a to-do from the keyboard.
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
 * Reads a click's selection into the editor at once. The browser tells ProseMirror about a new
 * selection a task after the mouseup, and a transaction in between (others' carets redraw as soon
 * as this person's focus is published) would write the old selection back over the click: the
 * caret would jump to where it was before. Clicking into a doc others are editing did exactly that.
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
 * The doc's properties (its frontmatter), drawn by the schema's own rule (lib/editor/extensions.ts) as
 * a panel that opens and closes on its summary. The summary's clicks and keys are its own, never the
 * editor's: Enter there opens the panel rather than splitting a block, and a click does not select it.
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
 * A page's own shortcuts, by TipTap's key names (`Mod-Shift-m`), each answering whether it handled the key
 * (PageEditor's `keys`). The names are read as the editor is made; each handler is asked through `run`, so
 * it is always the page's current one.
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
 * A `[[link]]` that may name a record in Fennec, Arctic or Corsac, drawn as the page's suite links say
 * (components/suite/SuiteLink.tsx `paintSuiteLink`): a chip, the author's text, an ordinary link, or the page link it
 * always was. A node view on the existing `pageLink` node, so the schema and the markdown are untouched; a link with
 * no prefix gets no view at all and is drawn exactly as before. The chip's and the button's own clicks are theirs,
 * never the editor's. An editor (not a reader) sees "Choose the record" on a name typed by hand.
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
