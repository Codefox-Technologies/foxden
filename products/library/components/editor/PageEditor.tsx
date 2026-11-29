"use client";
/**
 * The page editor (design §6.1): Notion-style blocks over a page's Y.Doc, saving markdown
 * underneath. A `/` menu, the markdown shortcuts Notion users type, a toolbar on any selection,
 * drag handles and Cmd/Ctrl+Shift+Up/Down to move blocks, tables edited as a grid, `[[` to link a
 * page, `@` to mention a person, images dropped or pasted, paste from Google Docs, Word and email, the
 * markdown source as a toggle, others' carets with their names, and undo that undoes only your own edits.
 *
 * Props:
 * - `ydoc`: the page's Y.Doc. The doc is its `default` fragment (lib/doc/codec.ts); whoever made
 *   the Y.Doc (the collab provider, or the lab's relay) keeps it in sync.
 * - `awareness?`: a y-protocols Awareness for the same doc. Given, others' carets and selections
 *   show with their names, in their stored hue (den canon v9, 7.9: `hueFor` their id), the hue their face has,
 *   and this person's caret is published under `user.name`.
 * - `user`: `{ name }`, this person as others see them.
 * - `editable`: false shows the page read-only, with no menus or handles.
 * - `onUploadImage?(file)`: stores an image and resolves to its URL, or toasts why not and rejects. Without it,
 *   images cannot be added (dropped and pasted image files are refused).
 * - `searchPages?(query)`: the pages `[[` offers, as `{ target, title }`. Without it, `[[` is text.
 * - `linkHref?(target)`: where a click on a `[[link]]` goes (Cmd/Ctrl+click: a new tab). Without it, a
 *   page link is not followed.
 * - `mentionPeople?()`: the people `@` offers (the active people who can read the page, never an agent),
 *   asked for once, the first time someone types `@`, and ranked as the comment composer ranks them
 *   (components/comments/MentionPicker.tsx). A pick is a mention, `[@Name](mailto:address)` in the
 *   markdown (lib/editor/mention.ts). Without it, `@` is text.
 * - `label?`: the editor's accessible name (default "Page").
 * - `extensions?`: more TipTap extensions, made once with the doc (the live page's clash marks).
 * - `barStart?`, `barEnd?`: what the page's bar carries besides its tools and the Markdown switch, which is
 *   always last: the live page's save line first, then its people, Comments, Suggest and "Save a version".
 * - `children?`: drawn between the bar and the page (the live page's clash notices).
 * - `selectionActions?(editor)`: more buttons in the toolbar a selection opens, after the formatting
 *   ones (a comment's "Comment"). Given, the toolbar opens on a read-only page too,
 *   holding these alone; without it, the toolbar is only for a page you can edit.
 * - `keys?`: the page's own shortcuts by TipTap's key names (`Mod-Shift-m`), each answering whether it
 *   handled the key (`EditorKeys`). The names are read as the editor is made; each handler is the
 *   current render's.
 * - `suite?`: where the page's links into Fennec, Arctic and Corsac are answered (components/suite, phase 4). Given,
 *   such a link is drawn as a chip whose card opens on a click, or as the author's text where the reader may not see
 *   the record (asked again whenever the page's links change), and the `[[` picker also links records: typing
 *   `[[fennec:` (or choosing "Link a record in Fennec…") searches that product as the writer. Without it, the editor
 *   is exactly as before.
 */
import { Collaboration } from "@tiptap/extension-collaboration";
import { CollaborationCaret } from "@tiptap/extension-collaboration-caret";
import { Dropcursor, Gapcursor, Placeholder } from "@tiptap/extensions";
import { Fragment, Slice, type Node as PMNode } from "@tiptap/pm/model";
import { NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { Extensions } from "@tiptap/core";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { Segmented } from "@/packages/brand/react/Filter";
import { ALT_MAX, altFrom } from "@/lib/editor/image-alt";
import { selectedImage } from "@/lib/editor/image-selection";
import { IMAGE_SIZE_WORDS, IMAGE_SIZES, isImageSize } from "@/lib/editor/image-size";
import { saysTitleAgain } from "@/lib/editor/repeats-title";
import { BubbleMenu } from "@tiptap/react/menus";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import { applyMarkdownToYDoc, YDOC_FRAGMENT, yDocToMarkdown } from "@/lib/doc/codec";
import { MentionPicker, rankPeople } from "@/components/comments/MentionPicker";
import type { Mentionable } from "@/lib/comments/people";
import { CALLOUT_KINDS, documentExtensions } from "@/lib/editor/extensions";
import { mentionFor } from "@/lib/editor/mention";
import { normalizePastedHtml } from "@/lib/editor/paste";
import { followPageLink } from "@/lib/links/href";
import { hueFor, isPersonHue } from "@/packages/brand/react/person-hues";
import { toolbarKey } from "@/packages/brand/react/editor-state";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { isMac } from "@/packages/brand/react/keys";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { RecordCard } from "@/components/suite/RecordCard";
import { choiceRow, productChoices, recordChoices, recordQuery, type SuiteChoice } from "@/components/suite/RecordPicker";
import { mayNameRecord, SuiteLinks, type RecordView, type SuiteSource } from "@/components/suite/SuiteLink";
import { BlockKeys, ClickSelection, PageKeys, PropertiesPanel, SuiteLinkViews, suggestionMenu, type EditorKeys, type MenuState } from "./behaviour";
import styles from "./PageEditor.module.css";

/** A page the `[[` menu and the Link box offer: what goes between the brackets, its title, and where it lives when that is another space. */
export interface PageOption { target: string; title: string; id?: string; space?: { slug: string; name: string } }

/** The `[[` menu's last row for a title no page has yet: a link written now to a page written later. */
interface NewPageChoice { kind: "new"; title: string }

/** What the `[[` menu lists: pages, and with `suite`, records and the products to link them in. */
type LinkChoice = PageOption | SuiteChoice | NewPageChoice;

/** How long after the page's links change they are asked about again. */
const SUITE_REFRESH_MS = 500;

export interface PageEditorProps {
  ydoc: Y.Doc;
  awareness?: Awareness;
  user: { name: string; id?: string };
  editable: boolean;
  onUploadImage?: (file: File) => Promise<string>;
  searchPages?: (query: string) => Promise<PageOption[]>;
  linkHref?: (target: string) => string;
  mentionPeople?: () => Promise<Mentionable[]>;
  label?: string;
  extensions?: Extensions;
  barStart?: ReactNode;
  barEnd?: ReactNode;
  /** What closes the bar, after the Markdown switch (the reading layout's details switch). */
  barLast?: ReactNode;
  children?: ReactNode;
  selectionActions?: (editor: Editor) => ReactNode;
  keys?: EditorKeys;
  suite?: SuiteSource;
  /** What an empty page offers under its first line, to a person who may edit it: `apply` writes Markdown into the page. */
  starter?: (apply: (markdown: string) => void) => ReactNode;
  /** Draw `children` in place of the page's body (the saved text, while the live page has not arrived). */
  bodyHidden?: boolean;
  /** The page's title, drawn above the editor. To someone who only reads the page, a first heading that says it again is hidden (lib/editor/repeats-title.ts); whoever may edit sees the page as written. */
  title?: string;
}

/** The origin of an edit made in the markdown source: this person's, so their undo covers it. */
export const SOURCE_ORIGIN = Symbol("library-markdown-source");

interface BlockChoice { title: string; hint: string; keywords: string; icon: IconName; run: (editor: Editor) => void }

/** Makes the block at the cursor a to-do: a bullet list's item, as a task. */
function toDo(editor: Editor) {
  editor.chain().toggleBulletList().command(({ tr }) => {
    const { $from } = tr.selection;
    for (let d = $from.depth; d > 0; d--) {
      const node = $from.node(d);
      if (node.type.name !== "listItem") continue;
      tr.setNodeMarkup($from.before(d), editor.schema.nodes.taskItem, { ...node.attrs, checked: false });
      return true;
    }
    return false;
  }).run();
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What the `/` menu inserts: every block the editor has, and nothing markdown cannot hold. */
function blockChoices(pickImage: (() => void) | null): BlockChoice[] {
  const choices: BlockChoice[] = [
    { title: "Text", hint: "A paragraph", keywords: "paragraph plain", icon: "pilcrow", run: (e) => e.chain().setParagraph().run() },
    ...[1, 2, 3].map((level) => ({
      title: `Heading ${level}`, hint: "#".repeat(level), keywords: `h${level} title`, icon: `heading-${level}` as IconName,
      run: (e: Editor) => e.chain().setHeading({ level: level as 1 | 2 | 3 }).run(),
    })),
    { title: "Bulleted list", hint: "-", keywords: "bullet unordered ul", icon: "list", run: (e) => e.chain().toggleBulletList().run() },
    { title: "Numbered list", hint: "1.", keywords: "ordered ol number", icon: "list-ordered", run: (e) => e.chain().toggleOrderedList().run() },
    { title: "To-do list", hint: "[]", keywords: "task checkbox checklist todo", icon: "list-todo", run: toDo },
    { title: "Quote", hint: ">", keywords: "blockquote", icon: "text-quote", run: (e) => e.chain().setBlockquote().run() },
    ...CALLOUT_KINDS.map((kind) => ({
      title: `Callout: ${capital(kind)}`, hint: `> [!${kind}]`, keywords: `callout alert ${kind}`, icon: "info" as IconName,
      run: (e: Editor) => e.chain().wrapIn("callout", { kind }).run(),
    })),
    { title: "Code", hint: "```", keywords: "code block snippet", icon: "code-xml", run: (e) => e.chain().setCodeBlock().run() },
    { title: "Divider", hint: "---", keywords: "rule hr line separator", icon: "minus", run: (e) => e.chain().setHorizontalRule().run() },
    { title: "Table", hint: "3 × 3", keywords: "grid table", icon: "table", run: (e) => e.chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { title: "Link to page", hint: "[[", keywords: "page wiki link", icon: "file-text", run: (e) => e.chain().insertContent("[[").run() },
  ];
  if (pickImage) choices.push({ title: "Image", hint: "Upload", keywords: "picture photo upload", icon: "image", run: () => pickImage() });
  return choices;
}

function filterChoices(choices: BlockChoice[], query: string): BlockChoice[] {
  const q = query.toLowerCase().trim();
  return q ? choices.filter((c) => (c.title + " " + c.keywords).toLowerCase().includes(q)) : choices;
}

/** The hue a person's caret wears: the one the collab service stamps, else their id's; none falls to the grey mark. */
function hueOf(user: Record<string, unknown>): string | undefined {
  return isPersonHue(user.hue) ? user.hue : typeof user.id === "string" && user.id ? hueFor(user.id) : undefined;
}

function caret(user: Record<string, unknown>): HTMLElement {
  const el = document.createElement("span");
  el.className = "lib-caret";
  const hue = hueOf(user);
  if (hue) el.dataset.hue = hue;
  const label = document.createElement("span");
  label.className = "lib-caret-label";
  label.textContent = String(user.name ?? "");
  el.append(label);
  return el;
}

/** A pasted or dropped slice loses the blank lines it had before it where it came from. */
function withoutPlacement(slice: Slice): Slice {
  const nodes: PMNode[] = [];
  slice.content.forEach((n) => nodes.push(n.type.spec.attrs?.gap && n.attrs.gap != null ? n.type.create({ ...n.attrs, gap: null }, n.content, n.marks) : n));
  return new Slice(Fragment.fromArray(nodes), slice.openStart, slice.openEnd);
}

function imageFiles(list: FileList | null | undefined): File[] {
  return [...(list ?? [])].filter((f) => f.type.startsWith("image/"));
}

export function PageEditor({ ydoc, awareness, user, editable, onUploadImage, searchPages, linkHref, mentionPeople, label = "Page", extensions = [], barStart, barEnd, barLast, children, selectionActions, keys, suite, starter, bodyHidden = false, title }: PageEditorProps) {
  const [slash, setSlash] = useState<MenuState<BlockChoice> | null>(null);
  const [pages, setPages] = useState<MenuState<LinkChoice> | null>(null);
  const [card, setCard] = useState<{ chip: HTMLElement; view: RecordView } | null>(null);
  // The page's suite links, made once with the editor's first render; the source is always this render's.
  const suiteLinks = useRef<SuiteLinks | null>(null);
  if (suite) {
    suiteLinks.current ??= new SuiteLinks(suite);
    suiteLinks.current.source = suite;
  }
  const [people, setPeople] = useState<MenuState<Mentionable> | null>(null);
  // The people `@` offers, asked for once (again only after a failure).
  const peopleAsked = useRef<Promise<Mentionable[]> | null>(null);
  const [linking, setLinking] = useState<{ top: number; left: number } | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // Where the selection's toolbar goes: above the words, unless the page's sticky bar is there (a selection on the first
  // lines, or one the bar has scrolled over), and then under them, so the bar never covers it and its buttons take their
  // own clicks. The bar's edge is read at each placing, since it moves as the page scrolls. Made once, so the menu is
  // not given new options on every render.
  const selectionPlacement = useRef({ flip: () => ({ padding: { top: barBottom(frame.current) + 8 } }) }).current;
  // What the editor's own handlers (made once, with the editor) reach for: always this render's.
  const actions = useRef<{
    openLink: () => void; upload?: typeof onUploadImage; search?: typeof searchPages; follow?: typeof linkHref; people?: typeof mentionPeople; keys?: EditorKeys; editor: Editor | null;
    links: SuiteLinks | null; card: (chip: HTMLElement, view: RecordView) => void; choose: (pos: number, node: PMNode) => void;
  }>({ openLink: () => {}, upload: onUploadImage, search: searchPages, follow: linkHref, people: mentionPeople, keys, editor: null, links: suiteLinks.current, card: () => {}, choose: () => {} });
  actions.current.upload = onUploadImage;
  actions.current.search = searchPages;
  actions.current.people = mentionPeople;
  actions.current.follow = linkHref;
  actions.current.keys = keys;
  const menuId = useId();

  const editor = useEditor({
    immediatelyRender: false,
    editable,
    extensions: [
      ...documentExtensions(),
      Collaboration.configure({ document: ydoc, field: YDOC_FRAGMENT, yUndoOptions: { trackedOrigins: [SOURCE_ORIGIN] } }),
      ...(awareness ? [CollaborationCaret.configure({
        provider: { awareness },
        user: { name: user.name, id: user.id, hue: user.id ? hueFor(user.id) : undefined },
        render: caret,
        selectionRender: (u: Record<string, unknown>) => ({ class: "lib-remote-selection", ...(hueOf(u) ? { "data-hue": hueOf(u)! } : {}) }),
      })] : []),
      Placeholder.configure({ placeholder: ({ node }) => (node.type.name === "heading" ? "Heading" : "Start writing, or press / for blocks") }),
      Dropcursor,
      Gapcursor,
      BlockKeys.configure({ onLink: () => actions.current.openLink() }),
      ClickSelection,
      PropertiesPanel,
      suggestionMenu<BlockChoice>("slashMenu", {
        char: "/",
        items: (query) => filterChoices(blockChoices(actions.current.upload ? () => fileInput.current?.click() : null), query),
        choose: (e, range, choice) => { e.chain().focus().deleteRange(range).run(); choice.run(e); },
        onChange: setSlash,
      }),
      suggestionMenu<LinkChoice>("pageMenu", {
        char: "[[",
        allowSpaces: true,
        items: async (query, signal) => {
          const links = actions.current.links;
          // `[[fennec:apex`: the writer's records in that product (components/suite/RecordPicker.tsx).
          const records = links ? recordQuery(query, links.products) : null;
          if (links && records) return recordChoices(links, records.product, records.q, signal);
          const found: LinkChoice[] = actions.current.search ? (await actions.current.search(query)).slice(0, 8) : [];
          // A wiki links first and writes later: a title no page has yet is offered as a link to a new page, which the
          // page's space then lists under "Linked, not written yet" and anyone who follows it is offered to write.
          const title = query.trim();
          const fresh: LinkChoice[] = title.length > 1 && !title.includes(":") && !found.some((f) => "title" in f && !("kind" in f) && f.title.toLowerCase() === title.toLowerCase()) ? [{ kind: "new", title }] : [];
          return links ? [...found, ...fresh, ...productChoices(query, links.products)] : [...found, ...fresh];
        },
        choose: (e, range, choice) => {
          if (!("kind" in choice)) {
            e.chain().focus().deleteRange(range).insertContent({ type: "pageLink", attrs: { target: choice.target, label: null } }).run();
          } else if (choice.kind === "new") {
            e.chain().focus().deleteRange(range).insertContent({ type: "pageLink", attrs: { target: choice.title, label: null } }).run();
          } else if (choice.kind === "record") {
            actions.current.links?.pick(choice.target, choice, choice.app);
            e.chain().focus().deleteRange(range).insertContent({ type: "pageLink", attrs: { target: choice.target, label: choice.label } }).run();
          } else if (choice.kind === "product") {
            e.chain().focus().deleteRange(range).insertContent(`[[${choice.prefix}:`).run();
          }
        },
        onChange: setPages,
      }),
      // A `[[link]]` into Fennec, Arctic or Corsac, drawn as the page's suite links say; only with `suite`.
      ...(suiteLinks.current
        ? [SuiteLinkViews.configure({ links: suiteLinks.current, onCard: (chip, view) => actions.current.card(chip, view), onChoose: (pos, node) => actions.current.choose(pos, node) })]
        : []),
      // `@` names a person who can read the page: a mention node, written as `[@Name](mailto:address)`.
      suggestionMenu<Mentionable>("mentionMenu", {
        char: "@",
        items: async (query) => {
          const ask = actions.current.people;
          if (!ask) return [];
          peopleAsked.current ??= ask().catch(() => { peopleAsked.current = null; return []; });
          return rankPeople(query, await peopleAsked.current);
        },
        choose: (e, range, person) => e.chain().focus().deleteRange(range).insertContent([{ type: "mention", attrs: mentionFor(person) }, { type: "text", text: " " }]).run(),
        onChange: setPeople,
      }),
      // The page's own shortcuts, only when it has some: an editor without them is made as before.
      ...(keys && Object.keys(keys).length > 0 ? [PageKeys.configure({ names: Object.keys(keys), run: (name, e) => actions.current.keys?.[name]?.(e) ?? false })] : []),
      ...extensions,
    ],
    editorProps: {
      attributes: { role: "textbox", "aria-multiline": "true", "aria-label": label, class: styles.prose! },
      transformPastedHTML: normalizePastedHtml,
      transformPasted: withoutPlacement,
      // A `[[link]]` opens the page it names, as Notion's page mentions do.
      handleClickOn: (_view, _pos, node, _nodePos, event) => {
        if (node.type.name !== "pageLink" || !actions.current.follow) return false;
        // A chip, a link to another product's page and the author's plain text are not page links: their own clicks, or none.
        const shown = actions.current.links?.view(String(node.attrs.target))?.show;
        if (shown && shown !== "name") return false;
        followPageLink(actions.current.follow(node.attrs.target as string), event);
        return true;
      },
      handlePaste: (view, event) => {
        // A page's own address, pasted alone, becomes a link that says the page's title (owner: it stayed
        // a bare address). It names the page by its id, so it follows the page through a rename or a move.
        const pasted = event.clipboardData?.getData("text/plain").trim() ?? "";
        const own = pasted.match(/^https?:\/\/[^\s/]+\/p\/(pge_[0-9A-Za-z]{16})(?:[?#]\S*)?$/);
        if (own && view.editable && pasted.startsWith(window.location.origin)) {
          event.preventDefault();
          const href = `/p/${own[1]}`;
          const at = view.state.selection;
          const put = (text: string) => actions.current.editor?.chain().focus().insertContentAt({ from: at.from, to: at.to }, { type: "text", text, marks: [{ type: "link", attrs: { href } }] }).run();
          void fetch(`/api/pages/${own[1]}/preview`)
            .then((r) => (r.ok ? (r.json() as Promise<{ title?: string }>) : null))
            .then((found) => put(found?.title || pasted), () => put(pasted));
          return true;
        }
        const files = imageFiles(event.clipboardData?.files);
        if (files.length === 0) return false;
        event.preventDefault();
        if (actions.current.upload) void insertImages(files);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = moved ? [] : imageFiles(event.dataTransfer?.files);
        if (files.length === 0) return false;
        event.preventDefault();
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        if (actions.current.upload) void insertImages(files, at);
        return true;
      },
    },
  }, [ydoc, awareness]);

  actions.current.editor = editor;
  actions.current.links = suiteLinks.current;
  // A chip opens its card, and a second click on it closes it.
  actions.current.card = (chip, view) => setCard((open) => (open?.chip === chip ? null : { chip, view }));
  // "Choose the record" on a name typed by hand: it becomes `[[fennec:Apex Rigging` again, and the picker searches it.
  actions.current.choose = (pos, node) => {
    const text = `[[${String(node.attrs.target)}`;
    editor?.chain().focus().command(({ tr, state }) => {
      tr.replaceWith(pos, pos + node.nodeSize, state.schema.text(text));
      tr.setSelection(TextSelection.create(tr.doc, pos + text.length));
      return true;
    }).run();
  };

  async function insertImages(files: File[], at?: number) {
    for (const file of files) {
      let src: string;
      try {
        src = await actions.current.upload!(file);
      } catch {
        // `onUploadImage` says why in its own toast (LivePage's `uploadImage`); here the image is only left out, and the
        // rest still try, rather than the rejection going nowhere.
        continue;
      }
      const image = { type: "image", attrs: { src, alt: file.name.replace(/\.[^.]+$/, "") || null } };
      const current = actions.current.editor;
      if (!current) return;
      if (at === undefined) current.chain().focus().insertContent(image).run();
      else current.chain().focus().insertContentAt(at, image).run();
    }
  }

  actions.current.openLink = () => {
    if (!editor) return;
    if (editor.state.selection.empty && editor.isActive("link")) editor.chain().extendMarkRange("link").run();
    const at = editor.view.coordsAtPos(editor.state.selection.from);
    // Under where the selection starts, kept on the screen: the box (its 320px form in its padding and border) would
    // otherwise run past a phone's right edge.
    const width = Math.min(330, window.innerWidth - 16);
    setLinking({ top: at.bottom + 6, left: Math.max(8, Math.min(at.left, window.innerWidth - width - 8)) });
  };

  // The active option of an open menu is announced through the editor itself.
  useEffect(() => {
    if (!editor) return;
    const open = slash ?? pages ?? people;
    const dom = editor.view.dom;
    if (open) {
      dom.setAttribute("aria-controls", menuId);
      dom.setAttribute("aria-activedescendant", `${menuId}-${open.selected}`);
    } else {
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-activedescendant");
    }
  }, [editor, slash, pages, people, menuId]);

  // The active option stays in sight as the arrow keys move through a long menu.
  useEffect(() => {
    const open = slash ?? pages ?? people;
    if (open) document.getElementById(`${menuId}-${open.selected}`)?.scrollIntoView({ block: "nearest" });
  }, [slash, pages, people, menuId]);

  // The page's suite links are asked about as the editor opens, and again a moment after its links change (anyone's edit).
  useEffect(() => {
    const links = suiteLinks.current;
    if (!editor || !links) return;
    const targets = () => {
      const out: string[] = [];
      editor.state.doc.descendants((n) => {
        if (n.type.name === "pageLink" && mayNameRecord(String(n.attrs.target))) out.push(String(n.attrs.target));
      });
      return out;
    };
    void links.refresh(targets());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      clearTimeout(timer);
      timer = setTimeout(() => void links.refresh(targets()), SUITE_REFRESH_MS);
    };
    editor.on("transaction", changed);
    return () => {
      clearTimeout(timer);
      editor.off("transaction", changed);
    };
  }, [editor]);

  // The source view follows edits made elsewhere (another person, a write from outside).
  useEffect(() => {
    if (source === null) return;
    const refresh = (_u: Uint8Array, origin: unknown) => { if (origin !== SOURCE_ORIGIN) setSource(yDocToMarkdown(ydoc)); };
    ydoc.on("update", refresh);
    return () => ydoc.off("update", refresh);
  }, [ydoc, source === null]); // eslint-disable-line react-hooks/exhaustive-deps

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) => e ? {
      bold: e.isActive("bold"), italic: e.isActive("italic"), strike: e.isActive("strike"), code: e.isActive("code"),
      link: e.isActive("link"), href: (e.getAttributes("link").href as string | undefined) ?? "", table: e.isActive("table"),
      heading: e.isActive("heading") ? ((e.getAttributes("heading").level as number | undefined) ?? 0) : 0,
      bullets: e.isActive("bulletList"), numbers: e.isActive("orderedList"), todo: e.isActive("taskList"), quote: e.isActive("blockquote"), codeBlock: e.isActive("codeBlock"),
      empty: e.isEmpty, canUndo: e.can().undo(), canRedo: e.can().redo(),
      opens: e.state.doc.firstChild?.type.name === "heading" ? e.state.doc.firstChild.textContent : null,
    } : null,
  });

  if (!editor) return <div className={styles.frame} aria-busy="true" />;

  const open = slash ?? pages;
  const products = suiteLinks.current?.products ?? [];
  const inProduct = !slash && pages ? recordQuery(pages.query, products) : null;
  return (
    <div
      className={styles.frame}
      ref={frame}
      data-editor
      data-view={source === null ? "rich" : "markdown"}
      onKeyDown={(e) => {
        // Alt+F10: from the text to its tools, as editors do; Escape there comes back (Tools).
        if (e.defaultPrevented || !e.altKey || e.key !== "F10") return;
        const stop = frame.current?.querySelector<HTMLElement>(`[role="toolbar"][aria-label="Formatting"] ${TOOL}[tabindex="0"]`);
        if (stop) { e.preventDefault(); stop.focus(); }
      }}
    >
      <div className={styles.bar} data-bar>
        <div className={styles.barStart}>
          {editable && source === null && !bodyHidden && (
            <span className={styles.undo} role="group" aria-label="Undo and redo">
              <Tool label="Undo" keys="Mod+Z" icon="undo-2" disabled={!active?.canUndo} run={() => editor.chain().focus().undo().run()} />
              <Tool label="Redo" keys="Mod+Shift+Z" icon="redo-2" disabled={!active?.canRedo} run={() => editor.chain().focus().redo().run()} />
            </span>
          )}
          {barStart}
        </div>
        <div className={styles.barEnd} data-bar-end>
          {barEnd}
          <Tooltip content={source === null ? "Show the page as Markdown" : "Back to the page as it reads"}>
            <button type="button" className="fx-editor-tool" aria-label="Markdown" aria-pressed={source !== null} data-view-switch onClick={() => setSource(source === null ? yDocToMarkdown(ydoc) : null)}>
              <Icon name="code-xml" />
              <span className="lib-wide-label">Markdown</span>
            </button>
          </Tooltip>
          {barLast}
        </div>
        {editable && source === null && !bodyHidden && (
          <Tools editor={editor} active={active} openLink={() => actions.current.openLink()} pickImage={onUploadImage ? () => fileInput.current?.click() : null} />
        )}
      </div>
      {children}

      {source !== null && (
        <SourceArea
          value={source}
          editable={editable}
          search={searchPages}
          onChange={(next) => {
            setSource(next);
            ydoc.transact(() => applyMarkdownToYDoc(ydoc, next), SOURCE_ORIGIN);
          }}
        />
      )}

      <div hidden={source !== null || bodyHidden} className={styles.body} ref={body} data-empty={active?.empty ? "" : undefined} data-title-repeated={!editable && title && saysTitleAgain(active?.opens, [title]) ? "" : undefined}>
        {editable && <DragHandle editor={editor} frame={frame} body={body} />}
        <EditorContent editor={editor} />
      </div>
      {/* An empty page, to someone who only reads it, says so rather than showing a blank sheet. */}
      {!editable && active?.empty && source === null && !bodyHidden && <p className={styles.nothing}>Nothing is written here yet.</p>}
      {/* An empty page offers its ways to begin under its first line; a first keystroke puts them away. */}
      {editable && starter && active?.empty && source === null && !bodyHidden && (
        <div className={styles.starter}>
          {starter((markdown) => {
            ydoc.transact(() => applyMarkdownToYDoc(ydoc, markdown), SOURCE_ORIGIN);
            // The empty line the page began with is not kept above what was put in.
            editor.commands.command(({ tr, state }) => {
              const first = state.doc.firstChild;
              if (first && first.type.name === "paragraph" && first.content.size === 0 && state.doc.childCount > 1) tr.delete(0, first.nodeSize);
              return true;
            });
            editor.commands.focus("start");
          })}
        </div>
      )}

      {(editable || selectionActions) && (
        <BubbleMenu
          editor={editor}
          shouldShow={({ state }) => !state.selection.empty && !(state.selection instanceof NodeSelection) && !selectedImage(state) && !editor.isActive("codeBlock")}
          options={selectionPlacement}
        >
          <div className={styles.toolbar} role="toolbar" aria-label="Selection">
            {editable && (
              <>
                <Tool label="Bold" keys="Mod+B" icon="bold" on={!!active?.bold} run={() => editor.chain().focus().toggleBold().run()} />
                <Tool label="Italic" keys="Mod+I" icon="italic" on={!!active?.italic} run={() => editor.chain().focus().toggleItalic().run()} />
                <Tool label="Strikethrough" keys="Mod+Shift+S" icon="strikethrough" on={!!active?.strike} run={() => editor.chain().focus().toggleStrike().run()} />
                <Tool label="Inline code" keys="Mod+E" icon="code" on={!!active?.code} run={() => editor.chain().focus().toggleCode().run()} />
                <Tool label="Link" keys="Mod+K" icon="link" on={!!active?.link} run={() => actions.current.openLink()} />
              </>
            )}
            {selectionActions?.(editor)}
          </div>
        </BubbleMenu>
      )}

      {/* An image, selected by someone who may edit the page: how wide it is drawn, and what it shows in words. */}
      {editable && (
        <BubbleMenu
          editor={editor}
          pluginKey="lib-image-tools"
          shouldShow={({ state }) => selectedImage(state) !== null}
          // Over the image's top edge, and kept on screen: never flipped under the image, and where the image's top
          // has scrolled away (an image taller than the window) it slides along the image to stay in view.
          options={{ placement: "top-start", offset: 8, flip: false, shift: { crossAxis: true, padding: { top: barBottom(frame.current) + 8, right: 8, bottom: 8, left: 8 } } }}
        >
          <ImageTools editor={editor} />
        </BubbleMenu>
      )}

      {linking && (
        <div className={`${styles.toolbar} ${styles.floating}`} style={{ top: linking.top, left: linking.left }} role="dialog" aria-label="Link">
          <LinkInput
            initial={active?.href ?? ""}
            search={searchPages}
            pick={(page) => {
              setLinking(null);
              editor.view.focus();
              // The words selected stay the words shown; with none selected, the page's title is.
              const { from, to, empty } = editor.state.selection;
              const label = empty ? null : editor.state.doc.textBetween(from, to, " ").trim() || null;
              editor.chain().focus().insertContentAt({ from, to }, { type: "pageLink", attrs: { target: page.target, label: label && label !== page.title ? label : null } }).run();
            }}
            cancel={() => setLinking(null)}
            done={(href) => {
              setLinking(null);
              // Focus goes back to the page now, not on the next frame as Tiptap's `focus()` does on a desktop:
              // the box is gone at once, so until that frame a key typed lands nowhere, and the next one replaces
              // the text just linked, which is still selected (a slow machine draws few frames).
              editor.view.focus();
              const chain = editor.chain().focus();
              if (href === null) chain.run();
              else if (href === "") chain.extendMarkRange("link").unsetLink().run();
              else if (editor.state.selection.empty) chain.insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).run();
              else chain.extendMarkRange("link").setLink({ href }).run();
            }}
          />
        </div>
      )}

      {open && open.rect && (
        <ul
          id={menuId}
          role="listbox"
          aria-label={slash ? "Insert a block" : inProduct ? `Link a record in ${inProduct.product.name}` : "Link to a page"}
          // It scrolls, so it is focusable; the arrow keys that drive it are the editor's, so focus goes back there.
          tabIndex={0}
          onFocus={() => editor.view.focus()}
          className={styles.menu}
          style={{ top: open.rect.bottom + 4, left: open.rect.left } as CSSProperties}
        >
          {open.items.map((item, i) => {
            const fresh = !slash && "kind" in item && item.kind === "new" ? (item as NewPageChoice) : null;
            const choice = !slash && !fresh && "kind" in item ? (item as SuiteChoice) : null;
            const page = item as PageOption;
            const { title, hint } = slash
              ? { title: (item as BlockChoice).title, hint: (item as BlockChoice).hint }
              : fresh
                ? { title: `Link to a new page: "${fresh.title}"`, hint: "Not written yet" }
                : choice
                  ? choiceRow(choice, products)
                  // Where it lives, in words, when that is another space; a page of this space needs no more than its title.
                  : { title: page.title, hint: page.target.includes(":") ? (page.space?.name ?? page.target) : "" };
            return (
              <li
                key={(choice?.kind ?? fresh?.kind ?? "") + (typeof title === "string" ? title : (item as PageOption).target) + i}
                id={`${menuId}-${i}`}
                role="option"
                aria-selected={i === open.selected}
                aria-disabled={choice?.kind === "note" || undefined}
                className={styles.menuItem}
                onMouseDown={(e) => { e.preventDefault(); open.choose(i); }}
              >
                <span className={styles.menuName}>
                  {slash && <Icon name={(item as BlockChoice).icon} />}
                  {fresh && <Icon name="file-plus" />}
                  {title}
                </span>
                <span className={styles.hint}>{hint}</span>
              </li>
            );
          })}
        </ul>
      )}

      {!open && people?.rect && (
        // WS2's picker, as the comment composer draws it; the editor keeps the focus and drives it.
        <div className={styles.people} style={{ top: people.rect.bottom, left: Math.max(8, Math.min(people.rect.left, window.innerWidth - 328)) }}>
          <MentionPicker id={menuId} options={people.items} query={people.query} active={people.selected} loading={false} onPick={(p) => people.choose(people.items.indexOf(p))} />
        </div>
      )}

      {card && <RecordCard chip={card.chip} view={card.view} onClose={() => setCard(null)} />}

      {onUploadImage && (
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          hidden
          aria-label="Image to add"
          onChange={(e) => { const files = imageFiles(e.target.files); e.target.value = ""; if (files.length) void insertImages(files); }}
        />
      )}
    </div>
  );
}

type Active = { bold: boolean; italic: boolean; strike: boolean; code: boolean; link: boolean; table: boolean; heading: number; bullets: boolean; numbers: boolean; todo: boolean; quote: boolean; codeBlock: boolean; canUndo: boolean; canRedo: boolean } | null;

const TOOL = "[data-editor-tool]";
const unchanging = () => () => {};
/** Whether the shortcuts are a Mac's, known once the page is in a browser. */
const useMac = () => useSyncExternalStore(unchanging, isMac, () => false);
const shortcut = (keys: string, mac: boolean) => (mac ? keys.replace("Mod+", "⌘").replace("Shift+", "⇧") : keys.replace("Mod", "Ctrl"));

/**
 * One of the page's tools, as the library's editor draws one (`fx-editor-tool`): its icon, its name and keys in a hint,
 * and a press that keeps the caret where it was.
 */
function Tool({ label, keys, icon, on, disabled, run }: { label: string; keys?: string; icon: IconName; on?: boolean; disabled?: boolean; run: () => void }) {
  const mac = useMac();
  return (
    <Tooltip content={<>{label}{keys && <> <kbd className="fx-kbd">{shortcut(keys, mac)}</kbd></>}</>}>
      <button
        type="button"
        className="fx-editor-tool"
        data-editor-tool=""
        aria-label={label}
        aria-pressed={on === undefined ? undefined : on}
        aria-disabled={disabled || undefined}
        aria-keyshortcuts={keys?.replace("Mod", mac ? "Meta" : "Control")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => { if (!disabled) run(); }}
      >
        <Icon name={icon} />
      </button>
    </Tooltip>
  );
}

/** A menu among the tools: a named button, and choices that each run and hand the caret back. */
function ToolMenu({ label, name, icon, children }: { label: string; name?: string; icon?: IconName; children: ReactNode }) {
  return (
    <Menu>
      <MenuTrigger className={`fx-editor-tool${icon ? "" : " fx-editor-style"}`} data-editor-tool="" aria-label={label} onMouseDown={(e) => e.preventDefault()}>
        {icon && <Icon name={icon} />}
        <span>{name ?? label}</span>
        <Icon name="chevron-down" size={14} />
      </MenuTrigger>
      <MenuContent aria-label={label}>{children}</MenuContent>
    </Menu>
  );
}

const STYLES = [["Text", "paragraph"], ["Heading 1", "heading-1"], ["Heading 2", "heading-2"], ["Heading 3", "heading-3"]] as const;

/**
 * The page's tools, always in sight on a page a person may edit (owner: the formatting was only a `/`
 * menu and a toolbar on a selection, which nobody finds), drawn as the library's editor toolbar draws its own: the
 * line's style, the marks, the lists, what can be put in, a table's rows and columns while the caret is in one, and
 * undo. Each is the `/` menu's own command (`blockChoices`), so the two never differ, and a press keeps the caret
 * where it was. One tab stop; the arrow keys move along it (APG toolbar), and Escape goes back to the text.
 */
function Tools({ editor, active, openLink, pickImage }: { editor: Editor; active: Active; openLink: () => void; pickImage: (() => void) | null }) {
  const blocks = blockChoices(pickImage);
  const block = (title: string) => () => {
    editor.chain().focus().run();
    blocks.find((b) => b.title === title)?.run(editor);
  };
  const style = active?.heading ? `Heading ${active.heading}` : "Text";
  const insert = blocks.filter((b) => ["Table", "Image", "Link to page", "Divider", "Code"].includes(b.title));
  const callouts = blocks.filter((b) => b.title.startsWith("Callout: "));
  const table: [string, () => boolean][] = [
    ["Add a row above", () => editor.chain().focus().addRowBefore().run()],
    ["Add a row below", () => editor.chain().focus().addRowAfter().run()],
    ["Add a column to the left", () => editor.chain().focus().addColumnBefore().run()],
    ["Add a column to the right", () => editor.chain().focus().addColumnAfter().run()],
  ];
  const tableDelete: [string, () => boolean][] = [
    ["Delete this row", () => editor.chain().focus().deleteRow().run()],
    ["Delete this column", () => editor.chain().focus().deleteColumn().run()],
    ["Delete the table", () => editor.chain().focus().deleteTable().run()],
  ];
  const keyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>(TOOL)];
    const at = items.indexOf(e.target as HTMLElement);
    if (at < 0 || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "Escape") { e.preventDefault(); editor.view.focus(); return; }
    const next = toolbarKey(e.key, items.length, at);
    if (next === null) return;
    e.preventDefault();
    for (const item of items) item.tabIndex = -1;
    items[next]!.tabIndex = 0;
    items[next]!.focus();
  };
  // One tab stop: the first tool, until the arrows have moved it.
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const items = [...(bar.current?.querySelectorAll<HTMLElement>(TOOL) ?? [])];
    const stop = items.find((item) => item.getAttribute("tabindex") === "0") ?? items[0];
    for (const item of items) item.tabIndex = item === stop ? 0 : -1;
  });
  return (
    <div ref={bar} className={`fx-editor-toolbar ${styles.tools}`} role="toolbar" aria-label="Formatting" onKeyDown={keyDown}>
      <ToolMenu label={`Text style: ${style}`} name={style}>
        <MenuRadioGroup value={style} onValueChange={(title) => block(title)()}>
          {STYLES.map(([title, sample]) => (
            <MenuRadioItem key={title} value={title}><span className="fx-editor-style-sample" data-style={sample}>{title}</span></MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </ToolMenu>
      <span className="fx-editor-separator" role="separator" aria-orientation="vertical" />
      <Tool label="Bold" keys="Mod+B" icon="bold" on={!!active?.bold} run={() => editor.chain().focus().toggleBold().run()} />
      <Tool label="Italic" keys="Mod+I" icon="italic" on={!!active?.italic} run={() => editor.chain().focus().toggleItalic().run()} />
      <Tool label="Strikethrough" keys="Mod+Shift+S" icon="strikethrough" on={!!active?.strike} run={() => editor.chain().focus().toggleStrike().run()} />
      <Tool label="Inline code" keys="Mod+E" icon="code" on={!!active?.code} run={() => editor.chain().focus().toggleCode().run()} />
      <Tool label="Link" keys="Mod+K" icon="link" on={!!active?.link} run={openLink} />
      <span className="fx-editor-separator" role="separator" aria-orientation="vertical" />
      <Tool label="Bulleted list" keys="Mod+Shift+8" icon="list" on={!!active?.bullets} run={block("Bulleted list")} />
      <Tool label="Numbered list" keys="Mod+Shift+7" icon="list-ordered" on={!!active?.numbers} run={block("Numbered list")} />
      <Tool label="To-do list" icon="list-todo" on={!!active?.todo} run={block("To-do list")} />
      <Tool label="Quote" keys="Mod+Shift+B" icon="text-quote" on={!!active?.quote} run={block("Quote")} />
      <span className="fx-editor-separator" role="separator" aria-orientation="vertical" />
      <ToolMenu label="Insert" icon="plus">
        {insert.map((b) => (
          <MenuItem key={b.title} onSelect={block(b.title)}>
            <span className="fx-menu-icon"><Icon name={b.icon} /></span>
            {b.title === "Code" ? "Code block" : b.title === "Link to page" ? "Link to another page" : b.title}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuLabel>Callout</MenuLabel>
        {callouts.map((b) => (
          <MenuItem key={b.title} onSelect={block(b.title)}>
            <span className="fx-menu-icon"><Icon name={b.title.endsWith("Tip") ? "sparkles" : b.title.endsWith("Note") ? "info" : "triangle-alert"} /></span>
            {b.title.slice("Callout: ".length)}
          </MenuItem>
        ))}
      </ToolMenu>
      {active?.table && (
        <ToolMenu label="Table" icon="table">
          {table.map(([name, run]) => <MenuItem key={name} onSelect={() => void run()}>{name}</MenuItem>)}
          <MenuSeparator />
          {tableDelete.map(([name, run]) => <MenuItem key={name} tone="danger" onSelect={() => void run()}>{name}</MenuItem>)}
        </ToolMenu>
      )}
    </div>
  );
}

/**
 * The page as its Markdown, with the one help a wiki's source needs (owner: linking had none here): type
 * `[[` and the pages of that name are listed in a strip over the text, as the rich page's menu lists them. The arrow
 * keys mark one, Enter or Tab writes it between the brackets and closes them, Escape puts the strip away. A title no
 * page has yet is simply typed and closed with `]]`: a link written now to a page written later.
 */
function SourceArea({ value, editable, search, onChange }: { value: string; editable: boolean; search?: (query: string) => Promise<PageOption[]>; onChange: (next: string) => void }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [linking, setLinking] = useState<{ from: number; query: string } | null>(null);
  const [found, setFound] = useState<PageOption[]>([]);
  const [marked, setMarked] = useState(0);
  const listId = useId();

  const look = () => {
    const el = area.current;
    if (!el || !search || !editable || el.selectionStart !== el.selectionEnd) return setLinking(null);
    const open = el.value.slice(0, el.selectionStart).match(/\[\[([^\[\]\n|#]*)$/);
    setLinking(open ? { from: el.selectionStart - open[1]!.length, query: open[1]! } : null);
  };
  const query = linking?.query ?? null;
  useEffect(() => {
    if (query === null || !search) { setFound([]); return; }
    let live = true;
    const wait = setTimeout(() => void search(query).then((pages) => { if (live) { setFound(pages.slice(0, 6)); setMarked(0); } }, () => {}), 120);
    return () => { live = false; clearTimeout(wait); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const take = (page: PageOption) => {
    const el = area.current;
    if (!el || !linking) return;
    const closed = el.value.slice(el.selectionStart, el.selectionStart + 2) === "]]";
    const next = `${el.value.slice(0, linking.from)}${page.target}${closed ? "" : "]]"}${el.value.slice(el.selectionStart)}`;
    const caret = linking.from + page.target.length + 2;
    onChange(next);
    setLinking(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(caret, caret); });
  };

  return (
    <>
      {linking && (
        <ul id={listId} role="listbox" aria-label="Link to a page" className={styles.sourcePages}>
          {found.map((page, i) => (
            <li key={page.target} id={`${listId}-${i}`} role="option" aria-selected={i === marked} className={styles.menuItem} onMouseDown={(e) => { e.preventDefault(); take(page); }}>
              <span>{page.title}</span>
              <span className={styles.hint}>{page.target.includes(":") ? (page.space?.name ?? "") : ""}</span>
            </li>
          ))}
          <li className={styles.linkNone}>{found.length ? "Enter takes the marked page." : linking.query ? "No page of that name yet."  : "Type a page's name."} Close with ]] to link to a page not written yet.</li>
        </ul>
      )}
      <textarea
        ref={area}
        className={`fx-textarea ${styles.source}`}
        aria-label="Markdown source"
        aria-controls={linking ? listId : undefined}
        aria-activedescendant={linking && found[marked] ? `${listId}-${marked}` : undefined}
        value={value}
        readOnly={!editable}
        spellCheck={false}
        onChange={(e) => { onChange(e.target.value); look(); }}
        onKeyUp={(e) => { if (!["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(e.key) || !linking) look(); }}
        onClick={look}
        onBlur={() => setLinking(null)}
        onKeyDown={(e) => {
          if (!linking) return;
          if (e.key === "Escape") { e.preventDefault(); setLinking(null); }
          else if (!found.length) return;
          else if (e.key === "ArrowDown") { e.preventDefault(); setMarked((m) => (m + 1) % found.length); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setMarked((m) => (m - 1 + found.length) % found.length); }
          else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); take(found[marked]!); }
        }}
      />
    </>
  );
}

/** Whether what was typed in the Link box is an address, not the name of a page to look for. */
const looksLikeAddress = (text: string) => /^(https?:\/\/|mailto:|tel:|\/|#)/i.test(text) || /^[^\s/]+\.[a-z]{2,}(\/\S*)?$/i.test(text);

/**
 * The Link box (owner: it took an address only, so a page's name typed into it made a link to nowhere):
 * an address pasted or typed is a link to it, and anything else looks for a page as it is typed, the pages found
 * listed under the box. Enter takes the page marked; an address with no scheme gets https.
 */
/**
 * Where the editor's own bar ends: nothing that floats over the page may sit under it. Stuck to the top of the screen
 * that is its sticky offset and its height; on a page not yet scrolled the bar still sits where it is drawn, lower
 * down, and an image in the page's first lines had its tools under the bar, where no press reached them.
 */
function barBottom(frame: HTMLElement | null): number {
  const bar = frame?.querySelector<HTMLElement>("[data-bar]");
  if (!bar) return 0;
  const box = bar.getBoundingClientRect();
  return Math.max((Number.parseFloat(getComputedStyle(bar).top) || 0) + box.height, box.bottom);
}

/** The widths an image may be given, with "as it is" for none (lib/editor/image-size.ts). */
const SIZE_OPTIONS = [{ value: "", label: "Its own size" }, ...IMAGE_SIZES.map((size) => ({ value: size, label: IMAGE_SIZE_WORDS[size] }))];

/**
 * The selected image, to someone who may edit the page: how wide it is drawn (lib/editor/image-size.ts) and what it
 * shows, in words, for whoever cannot see it (lib/editor/image-alt.ts). Both are kept in the page's own Markdown. A
 * width is chosen at a press; Enter or Save writes the words, and an empty box leaves the image with none.
 */
function ImageTools({ editor }: { editor: Editor }) {
  // The selected image, read from the editor as it changes: choosing an image changes nothing else this component
  // is drawn from, so without this it kept showing whatever was selected when it was first drawn (nothing).
  const image = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const chosen = selectedImage(e.state);
      return chosen ? { at: chosen.at, alt: (chosen.attrs.alt as string | null | undefined) ?? "", size: chosen.attrs.size } : null;
    },
    equalityFn: (a, b) => a?.at === b?.at && a?.alt === b?.alt && a?.size === b?.size,
  });
  const at = image?.at ?? -1;
  const stored = image?.alt ?? "";
  const altId = useId();
  const [alt, setAlt] = useState(stored);
  // Another image chosen, or the same one changed by someone else typing in the page: the box shows that image's words.
  useEffect(() => setAlt(stored), [at, stored]);
  if (!image) return null;
  // The image stays the one chosen after the change, so its tools stay with it for the next one.
  const set = (attrs: Record<string, unknown>) => editor.chain().setNodeSelection(at).updateAttributes("image", attrs).setNodeSelection(at).run();
  const save = () => {
    const next = altFrom(alt);
    if (next !== (stored || null)) set({ alt: next });
    setAlt(next ?? "");
  };
  return (
    <div className={`${styles.toolbar} ${styles.imageTools}`} role="group" aria-label="Image">
      <Segmented label="How wide the image is" size="sm" options={SIZE_OPTIONS} value={isImageSize(image.size) ? image.size : ""} onValueChange={(size) => set({ size: isImageSize(size) ? size : null })} />
      <form className={styles.altForm} onSubmit={(e) => { e.preventDefault(); save(); }}>
        {/* Said in sight, since the box usually opens holding the file's name: what the words are for. */}
        <label className={styles.altLabel} htmlFor={altId}>
          Describe this image for people who cannot see it
        </label>
        <div className={styles.altRow}>
          <input
            id={altId}
            className="fx-input fx-input-sm"
            placeholder="A chart of sales by month, rising since March"
            maxLength={ALT_MAX}
            value={alt}
            onChange={(e) => setAlt(e.target.value)}
            // Escape goes back to the page with the image still chosen, and leaves the words as they were.
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              setAlt(stored);
              editor.chain().focus().setNodeSelection(at).run();
            }}
          />
          <button type="submit" className="fx-btn fx-btn-sm" disabled={altFrom(alt) === (stored || null)}>
            Save description
          </button>
        </div>
      </form>
    </div>
  );
}

function LinkInput({ initial, done, cancel, search, pick }: { initial: string; done: (href: string | null) => void; cancel: () => void; search?: (query: string) => Promise<PageOption[]>; pick: (page: PageOption) => void }) {
  const [href, setHref] = useState(initial);
  const [found, setFound] = useState<PageOption[]>([]);
  const [marked, setMarked] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const typed = href.trim();
  const looking = !!search && typed.length > 0 && !looksLikeAddress(typed);
  useEffect(() => {
    if (!looking || !search) { setFound([]); return; }
    let live = true;
    const wait = setTimeout(() => void search(typed).then((pages) => { if (live) { setFound(pages.slice(0, 6)); setMarked(0); } }, () => {}), 120);
    return () => { live = false; clearTimeout(wait); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, looking]);
  const submit = () => {
    if (looking && found[marked]) return pick(found[marked]!);
    if (looking) return; // A name no page has, and not an address: nothing to link to yet.
    done(typed && !/^(https?:\/\/|mailto:|tel:|\/|#)/i.test(typed) ? `https://${typed}` : typed);
  };
  return (
    <form className={styles.linkForm} onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <input
        ref={input}
        className="fx-input fx-input-sm"
        aria-label="Link to a page or an address"
        placeholder="Type a page's name, or paste a link"
        role="combobox"
        aria-expanded={looking && found.length > 0}
        aria-controls={listId}
        aria-activedescendant={looking && found[marked] ? `${listId}-${marked}` : undefined}
        value={href}
        onChange={(e) => setHref(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); done(null); }
          else if (e.key === "ArrowDown" && found.length) { e.preventDefault(); setMarked((m) => (m + 1) % found.length); }
          else if (e.key === "ArrowUp" && found.length) { e.preventDefault(); setMarked((m) => (m - 1 + found.length) % found.length); }
        }}
        onBlur={cancel}
      />
      {looking && (
        <ul id={listId} role="listbox" aria-label="Pages" className={styles.linkPages}>
          {found.map((page, i) => (
            <li key={page.target} id={`${listId}-${i}`} role="option" aria-selected={i === marked} className={styles.menuItem} onMouseDown={(e) => { e.preventDefault(); pick(page); }}>
              <span>{page.title}</span>
              <span className={styles.hint}>{page.target.includes(":") ? (page.space?.name ?? "") : ""}</span>
            </li>
          ))}
          {found.length === 0 && <li className={styles.linkNone}>No page of that name. Paste an address to link outside.</li>}
        </ul>
      )}
    </form>
  );
}

/** A handle beside the block under the pointer, placed in the editor's body; dragging it moves the block (PM drops the node). */
function DragHandle({ editor, frame, body }: { editor: Editor; frame: RefObject<HTMLDivElement | null>; body: RefObject<HTMLDivElement | null> }) {
  const [block, setBlock] = useState<{ pos: number; top: number } | null>(null);
  const view = editor.view;
  useEffect(() => {
    const host = frame.current;
    if (!host) return;
    const move = (e: MouseEvent) => {
      const box = view.dom.getBoundingClientRect();
      const hit = view.posAtCoords({ left: box.left + box.width / 2, top: e.clientY });
      if (!hit) return;
      const $pos = view.state.doc.resolve(hit.pos);
      const pos = $pos.depth === 0 ? (hit.inside >= 0 ? hit.inside : null) : $pos.before(1);
      const node = pos === null ? null : view.state.doc.nodeAt(pos);
      const dom = pos === null ? null : (view.nodeDOM(pos) as HTMLElement | null);
      if (pos === null || !node || node.type.name === "frontmatter" || !dom?.getBoundingClientRect) { setBlock(null); return; }
      setBlock({ pos, top: dom.getBoundingClientRect().top - (body.current ?? host).getBoundingClientRect().top });
    };
    host.addEventListener("mousemove", move);
    return () => host.removeEventListener("mousemove", move);
  }, [view, frame, body]);

  const start = (e: DragEvent<HTMLButtonElement>) => {
    if (!block) return;
    const selection = NodeSelection.create(view.state.doc, block.pos);
    view.dispatch(view.state.tr.setSelection(selection));
    const slice = selection.content();
    // ProseMirror's own drag state; `node` (typed only internally) makes the drop delete exactly this block.
    (view as unknown as { dragging: object }).dragging = { slice, move: true, node: selection };
    e.dataTransfer.effectAllowed = "copyMove";
    e.dataTransfer.setData("text/plain", selection.node.textContent);
    const dom = view.nodeDOM(block.pos);
    if (dom instanceof HTMLElement) e.dataTransfer.setDragImage(dom, 0, 0);
  };

  return block ? (
    <button
      type="button"
      tabIndex={-1}
      draggable
      className={styles.handle}
      style={{ top: block.top }}
      aria-label="Drag to move this block (Cmd or Ctrl, Shift and an arrow key also move it)"
      onDragStart={start}
      onDragEnd={() => setBlock(null)}
    >
      ⠿
    </button>
  ) : null;
}

export default PageEditor;
