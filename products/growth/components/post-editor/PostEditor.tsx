"use client";

import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { BlockOutline, focusBlock } from "@/packages/brand/react/BlockCanvas";
import { Button, IconButton } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { SyncState } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { Tooltip } from "@/packages/brand/react/Popover";
import { BrowserWindow, PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { TabPanel, Tabs } from "@/packages/brand/react/Tabs";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { InspectorHead } from "@/components/inspector/parts";
import { StateMark } from "@/components/moments/StateMark";
import { postStateMark } from "@/components/blog/states";
import { EditorFoot, EditorHead } from "@/components/shell/EditorChrome";
import { record, redo, startHistory, undo, type History } from "@/components/email-editor/editor-state";
import { FormatBar } from "@/components/email-editor/FormatBar";
import { ImageLibrary, type LibraryImage } from "@/components/email-editor/Palette";
import type { RichKind } from "@/components/email-editor/RichText";
import { PageCanvas } from "@/components/page-editor/PageCanvas";
import { BeforeItGoesLive } from "@/components/page-editor/PageEditor";
import { PageInspector } from "@/components/page-editor/PageInspector";
import { PAGE_BLOCK_ICONS, PagePalette } from "@/components/page-editor/PagePalette";
import { checkPost, newPostBlock, plainWords, POST_BLOCK_KINDS, postName, type PostBlockType, type PostDocument, type PostFacts, type PostHead as Head, type PostSettings as Settings } from "@/lib/blog/document";
import type { BlogLook } from "@/lib/blog/look";
import { blogHeaderHtml, postAsPage, postHeadingClass, renderPost, type BlogCategoryView, type PostContext } from "@/lib/blog/render";
import type { PostState } from "@/lib/blog/words";
import type { GuideView } from "@/lib/guides/views";
import type { FormFacts, GuideFacts, PageDocument, QuotableWords } from "@/lib/pages/document";
import type { FormView } from "@/lib/pages/render";
import { focusWords, PostHead } from "./PostHead";
import { AddressSection, BylineSection, CategoriesSection, ScheduleSection, SharingSection } from "./PostSettings";
import { blockBefore, findPostBlock, insertPostBlock, insertPostBlockAfter, primaryAction, removePostBlock, setPostHead, setPostSettings, withPageBlocks } from "./post-state";
import "@/components/pages/pages.css";
import { watchMedia } from "@/components/shell/media";
import "./post-editor.css";
import { useLeaveGuard } from "@/components/shell/useLeaveGuard";

/**
 * Everything the person does is one document in one history; Save sends it to the screen's action, which
 * reads it through the same rules a tool would. The live post never changes on Save.
 */

export interface PostLook {
  company: { name: string; address: string | null; logoUrl: string | null };
  companyAccent: string | null;
  baseUrl: string;
  pampasOrigin: string | null;
  confirmationCanGo: boolean;
  blog: { name: string; look: BlogLook; address: string; endFormId: string | null; endGuideId: string | null };
  /** As a reader types it, before a post's slug: "blog.example.com/" or "growth.example.com/b/". */
  prefix: string;
  host: string;
}

/** It carries the draft's last change the editor loaded, so it never overwrites a newer one. */
export interface PostSave {
  document: PostDocument;
  slug: string;
  base?: string;
}

export interface PostEditorProps {
  postId: string;
  initial: { document: PostDocument; slug: string; base?: string };
  look: PostLook;
  /** Every category, archived ones marked (a post may still name one), in the menu's order. */
  categories: readonly BlogCategoryView[];
  forms: FormView[];
  formFacts: FormFacts[];
  guides?: GuideView[];
  guideFacts?: GuideFacts[];
  makeGuide?: (name: string) => Promise<{ guide?: GuideView; facts?: GuideFacts; error?: string }>;
  readGuide?: (id: string) => Promise<{ guide?: GuideView; facts?: GuideFacts; error?: string }>;
  images: LibraryImage[];
  quotes?: readonly QuotableWords[];
  me: string;
  state?: PostState;
  /** When a post that was live was taken down, so its mark says it (never "Draft"). */
  takenDownAt?: string | null;
  /** Null while it is not live. */
  liveAddress?: string | null;
  /** Why the address cannot change now (the post is live or scheduled), or null. */
  addressLocked: string | null;
  /** Absent, nothing is saved and Save says so. */
  save?: (input: PostSave) => Promise<ActionState & { base?: string }>;
  makeForm?: () => Promise<{ form?: FormView; facts?: FormFacts; error?: string }>;
  makeCategory?: (name: string) => Promise<{ category?: BlogCategoryView; error?: string }>;
  /**
   * The draft as the editor holds it is saved, then published exactly as saved; the answer says where to
   * go next.
   */
  publish?: (input: PostSave & { publishAt: string; zone?: string }) => Promise<ActionState & { href?: string; base?: string }>;
  openSettings?: boolean;
}

type View = "edit" | "desktop" | "phone";
const KINDS = POST_BLOCK_KINDS;
const KIND_TYPES = new Set<string>(KINDS.map((k) => k.type));
const LABEL = Object.fromEntries(KINDS.map((k) => [k.type, k.label])) as Record<PostBlockType, string>;
const WORDS = new Set(["text", "heading", "quote"]);

const NARROW = "(max-width: 760px)";
const subscribeNarrow = watchMedia(NARROW);
const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable);
const blockWords = (id: string) => `[data-block-id="${id}"]`;

export function PostEditor(props: PostEditorProps) {
  const { look } = props;
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches, () => false);
  const [history, setHistory] = useState<History<PostDocument>>(() => startHistory(props.initial.document));
  const doc = history.doc;
  const [slug, setSlug] = useState(props.initial.slug);
  const [forms, setForms] = useState(props.forms);
  const [facts, setFacts] = useState(props.formFacts);
  const [guides, setGuides] = useState(props.guides ?? []);
  const [guideFacts, setGuideFacts] = useState(props.guideFacts ?? []);
  const [categories, setCategories] = useState(props.categories);
  const [images, setImages] = useState(props.images);
  const [selected, setSelected] = useState<string | null>(null);
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const [view, setView] = useState<View>("edit");
  const [startTab, setStartTab] = useState<"blocks" | "images">("blocks");
  const [imageTarget, setImageTarget] = useState<string | null>(null);
  const [active, setActive] = useState<{ editor: Editor; kind: RichKind } | null>(null);
  const [sheet, setSheet] = useState<"blocks" | "settings" | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(props.openSettings ?? false);
  const [publishAt, setPublishAt] = useState("");
  const [savedAs, setSavedAs] = useState(() => JSON.stringify({ doc: props.initial.document, slug: props.initial.slug }));
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const router = useRouter();
  const [base, setBase] = useState(props.initial.base);
  const canvasRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<HTMLDivElement>(null);

  const dirty = JSON.stringify({ doc, slug }) !== savedAs;
  /** `key` names typing in one place, which Undo takes as one step. Always on the latest post. */
  const change = useCallback((next: (d: PostDocument) => PostDocument, key?: string) => setHistory((h) => record(h, next(h.doc), key)), []);
  const onHead = useCallback((patch: Partial<Head>, key?: string) => change((d) => setPostHead(d, patch), key), [change]);
  const onSettings = useCallback((patch: Partial<Settings>, key?: string) => change((d) => setPostSettings(d, patch), key), [change]);

  const page: PageDocument = useMemo(() => postAsPage(doc, look.blog.look), [doc, look.blog.look]);
  const onPage = useCallback((next: PageDocument, key?: string) => change((d) => withPageBlocks(d, next), key), [change]);

  // The blog's address ends in a slash.
  const address = `${look.blog.address}${slug}`;
  const ctx: PostContext = useMemo(
    () => ({
      name: postName(doc),
      company: look.company,
      companyAccent: look.companyAccent,
      baseUrl: look.baseUrl,
      address,
      pageId: "",
      forms: Object.fromEntries(forms.map((f) => [f.id, f])),
      guides: Object.fromEntries(guides.map((g) => [g.id, g])),
      pampasOrigin: look.pampasOrigin,
      images: Object.fromEntries(images.map((i) => [i.src, { width: i.width, height: i.height }])),
      blog: { name: look.blog.name, look: look.blog.look, address: look.blog.address, categories },
    }),
    [doc, look, address, forms, guides, images, categories],
  );
  const shown = useDeferredValue(doc);
  const postFacts: PostFacts = useMemo(
    () => ({
      forms: new Map(facts.map((f) => [f.id, f])),
      guides: new Map(guideFacts.map((g) => [g.id, g])),
      confirmationCanGo: look.confirmationCanGo,
      pampasOrigin: look.pampasOrigin,
      pageOrigin: new URL(look.baseUrl).origin,
      categories: new Map(categories.map((c) => [c.id, { name: c.name, archived: Boolean(c.archived) }])),
      images: new Map(images.map((i) => [i.src, { width: i.width, height: i.height }])),
      privacyLink: Boolean(look.blog.look.footer.privacyUrl),
    }),
    [facts, guideFacts, look, categories, images],
  );
  const problems = useMemo(() => checkPost(shown, { facts: postFacts }).problems, [shown, postFacts]);
  const rendered = useMemo(() => (view === "edit" ? "" : renderPost(shown, ctx, { preview: true, noScript: true, endFormId: look.blog.endFormId, endGuideId: look.blog.endGuideId }).html), [view, shown, ctx, look.blog.endFormId, look.blog.endGuideId]);
  const notes = useMemo(() => {
    const out = new Map<string, string>();
    for (const p of problems) if (p.blockId && !out.has(p.blockId)) out.set(p.blockId, p.level === "fix" ? "Fix before it goes live" : "Worth a look");
    return out;
  }, [problems]);

  // A selection whose block went away (Undo, a removal) lets go.
  useEffect(() => {
    if (selected && selected !== "cover" && !findPostBlock(doc, selected)) setSelected(null);
    if (selected === "cover" && !doc.head.cover.src) setSelected(null);
  }, [doc, selected]);

  const save = useCallback(async (): Promise<boolean> => {
    if (saving || !props.save) return false;
    setSaving(true);
    setSaveError(null);
    const snapshot = JSON.stringify({ doc, slug });
    try {
      const done = await answerOf(props.save({ document: doc, slug, base }));
      if (done.error) {
        setSaveError(done.error);
        toastError("Not saved", done.error);
        return false;
      }
      if (done.base) setBase(done.base);
      setSavedAs(snapshot);
      return true;
    } finally {
      setSaving(false);
    }
  }, [doc, slug, base, props, saving]);

  // The editor's draft is saved and goes exactly as saved.
  const publish = useCallback(async () => {
    if (publishing || !props.publish) return;
    setPublishing(true);
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const snapshot = JSON.stringify({ doc, slug });
      const done = await answerOf(props.publish({ document: doc, slug, base, publishAt, zone }));
      // Saved, though it did not go (a check stopped it): the editor is on the saved draft.
      if (done.base) {
        setBase(done.base);
        setSavedAs(snapshot);
      }
      if (done.error) {
        toastError(publishAt ? "Not scheduled" : "Not published", done.error);
        return;
      }
      setSavedAs(snapshot);
      toast(done.notice ?? "Published.", { tone: "success" });
      if (done.href) router.push(done.href);
    } finally {
      setPublishing(false);
    }
  }, [publishing, props, doc, slug, base, publishAt, router]);

  // Wherever the keyboard is but a field that keeps its own Undo.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        void save();
        return;
      }
      if (typing(event.target) && !(event.target as HTMLElement).isContentEditable) return;
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        setHistory(undo);
      } else if ((key === "z" && event.shiftKey) || key === "y") {
        event.preventDefault();
        setHistory(redo);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  useLeaveGuard(dirty && Boolean(props.save), "post");

  const chosenBlock = selected && selected !== "cover" ? findPostBlock(doc, selected) : null;
  const insertIndex = (): number => (insertAt !== null ? insertAt : chosenBlock ? chosenBlock.index + 1 : doc.blocks.length);
  const where = insertAt !== null ? `Adds at position ${insertAt + 1}.` : chosenBlock ? "Adds after the chosen block." : "Adds at the end of the post.";

  /** The keyboard's way to choose a picture at once. */
  const toLibrary = () => {
    let tries = 20;
    const step = () => {
      const root = narrow ? document : startRef.current;
      const tile = root?.querySelector<HTMLElement>(".fx-image-tile");
      if (tile) return tile.focus();
      if (--tries > 0) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  const add = (type: PostBlockType, index = insertIndex()) => {
    const block = newPostBlock(type);
    // A new sign-up block starts on the first form there is, so it shows something at once.
    if (block.type === "form" && forms[0]) block.formId = forms[0].id;
    // The first guide that takes requests, or the first there is.
    if (block.type === "guide") block.guideId = (guides.find((g) => g.state === "open") ?? guides[0])?.id ?? "";
    change((d) => insertPostBlock(d, index, block));
    setInsertAt(null);
    setSelected(block.id);
    setView("edit");
    setSheet(null);
    if (type === "image") {
      setImageTarget(block.id);
      setStartTab("images");
      if (narrow) setSheet("blocks");
      if (images.length) return toLibrary();
    }
    if (WORDS.has(type)) focusWords(canvasRef.current, blockWords(block.id), "start");
    else requestAnimationFrame(() => focusBlock(canvasRef.current, block.id));
  };

  const pickImage = (image: LibraryImage) => {
    const target = imageTarget;
    const block = target && target !== "cover" ? findPostBlock(doc, target)?.block : null;
    let focus: string | null = null;
    if (target === "cover") {
      onHead({ cover: { ...doc.head.cover, src: image.src } });
      setSelected("cover");
    } else if (block && block.type === "image") {
      change((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === block.id && b.type === "image" ? { ...b, src: image.src } : b)) }));
      setSelected(block.id);
      focus = block.id;
    } else {
      const made = { ...(newPostBlock("image") as Extract<PostDocument["blocks"][number], { type: "image" }>), src: image.src };
      change((d) => insertPostBlock(d, insertIndex(), made));
      setInsertAt(null);
      setSelected(made.id);
      focus = made.id;
    }
    setImageTarget(null);
    setStartTab("blocks");
    setSheet(null);
    setView("edit");
    // The picture's block takes the keyboard, so Alt with an arrow moves it at once.
    if (focus) requestAnimationFrame(() => requestAnimationFrame(() => focusBlock(canvasRef.current, focus)));
  };
  const chooseImage = (target: string) => {
    setImageTarget(target);
    if (target !== "cover") setSelected(target);
    setStartTab("images");
    if (narrow) setSheet("blocks");
  };
  const select = (id: string | null) => {
    setSelected(id);
    if (id) setInsertAt(null);
  };
  const show = (id: string) => {
    setView("edit");
    setSelected(id);
    requestAnimationFrame(() => focusBlock(canvasRef.current, id));
  };

  // Enter on an empty last line makes the next text block; Backspace in an empty one takes it out.
  const writing = useMemo(
    () => ({
      onEnterAtEmptyEnd: (id: string) => {
        const block = newPostBlock("text");
        change((d) => insertPostBlockAfter(d, id, block));
        setSelected(block.id);
        focusWords(canvasRef.current, blockWords(block.id), "start");
      },
      onBackspaceWhenEmpty: (id: string) => {
        const before = blockBefore(doc, id);
        change((d) => removePostBlock(d, id));
        if (before && WORDS.has(before.type)) {
          setSelected(before.id);
          focusWords(canvasRef.current, blockWords(before.id), "end");
        } else if (before) {
          setSelected(before.id);
          requestAnimationFrame(() => focusBlock(canvasRef.current, before.id));
        } else {
          setSelected(null);
          focusWords(canvasRef.current, ".growth-post-standfirst", "end");
        }
      },
    }),
    [change, doc],
  );
  /** Into the first text block, or a new one at the top when the post starts otherwise. */
  const intoBlocks = () => {
    const first = doc.blocks[0];
    if (first?.type === "text") {
      setSelected(first.id);
      return focusWords(canvasRef.current, blockWords(first.id), "start");
    }
    const block = newPostBlock("text");
    change((d) => insertPostBlock(d, 0, block));
    setSelected(block.id);
    focusWords(canvasRef.current, blockWords(block.id), "start");
  };
  const editByline = () => {
    setSelected(null);
    if (narrow) setSheet("settings");
    let tries = 20;
    const step = () => {
      const field = document.getElementById("post-byline-name");
      if (field) return field.focus();
      if (--tries > 0) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };

  /** In a tab of its own: nothing is saved and nothing posts. */
  const openAsVisitor = () => {
    const html = renderPost(doc, ctx, { preview: true, endFormId: look.blog.endFormId, endGuideId: look.blog.endGuideId }).html;
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  const makeForm = props.makeForm
    ? async () => {
        const made = await answerOf(props.makeForm!());
        if (made.form) {
          setForms((list) => [...list, made.form!]);
          if (made.facts) setFacts((list) => [...list, made.facts!]);
        } else if (made.error) toastError("No form made", made.error);
        return made;
      }
    : undefined;
  const knowGuide = (made: { guide?: GuideView; facts?: GuideFacts }) => {
    if (made.guide) setGuides((list) => [made.guide!, ...list.filter((g) => g.id !== made.guide!.id)]);
    if (made.facts) setGuideFacts((list) => [made.facts!, ...list.filter((g) => g.id !== made.facts!.id)]);
  };
  const makeGuide = props.makeGuide
    ? async (guideName: string) => {
        const made = await answerOf(props.makeGuide!(guideName));
        if (made.guide) knowGuide(made);
        return made;
      }
    : undefined;
  const guideFiled = props.readGuide
    ? async (id: string) => {
        const read = await answerOf(props.readGuide!(id));
        if (read.guide) knowGuide(read);
        else if (read.error) toastError("The guide could not be read", read.error);
      }
    : undefined;
  const makeCategory = props.makeCategory
    ? async (name: string) => {
        const made = await answerOf(props.makeCategory!(name));
        if (made.category) setCategories((list) => [...list, made.category!]);
        return made;
      }
    : undefined;

  const imageTargetWords =
    imageTarget === "cover"
      ? "Pressing a picture makes it the post's cover."
      : imageTarget && findPostBlock(doc, imageTarget)
        ? "Pressing a picture puts it in the chosen block."
        : `Pressing a picture adds it ${insertAt !== null ? `at position ${insertAt + 1}` : chosenBlock ? "after the chosen block" : "at the end of the post"}.`;

  const outline = doc.blocks.map((b) => ({ id: b.id, label: (b.type === "heading" && plainWords(b.content).trim()) || LABEL[b.type], icon: <Icon name={PAGE_BLOCK_ICONS[b.type]} /> }));
  const reach = (id: string) => {
    setView("edit");
    select(id);
    setSheet(null);
    requestAnimationFrame(() => focusBlock(canvasRef.current, id));
  };

  const startPane = (
    <Tabs label="Add to the post" variant="pills" size="sm" value={startTab} onValueChange={(v) => setStartTab(v as "blocks" | "images")} items={[{ value: "blocks", label: "Blocks" }, { value: "images", label: "Images", count: images.length }]}>
      <TabPanel value="blocks">
        <div className="growth-page-builder-blocks">
          <section className="growth-page-builder-part" aria-labelledby="growth-post-on-post">
            <h2 id="growth-post-on-post" className="growth-page-builder-label">
              On this post
            </h2>
            {outline.length ? <BlockOutline label="On this post" blocks={outline} selected={chosenBlock?.block.id ?? null} onSelect={reach} /> : <p className="growth-muted growth-palette-where">Nothing under the head yet.</p>}
          </section>
          <section className="growth-page-builder-part" aria-labelledby="growth-post-add">
            <h2 id="growth-post-add" className="growth-page-builder-label">
              Add a block
            </h2>
            <PagePalette kinds={KINDS} where={where} onInsert={(type) => add(type as PostBlockType)} />
          </section>
        </div>
      </TabPanel>
      <TabPanel value="images">
        <ImageLibrary images={images} target={imageTargetWords} onUploaded={(image) => setImages((list) => [image, ...list])} onPick={pickImage} />
      </TabPanel>
    </Tabs>
  );

  const pictureName = (src: string) => images.find((i) => i.src === src)?.name;
  const inspector =
    selected === "cover" && doc.head.cover.src ? (
      <CoverPanel cover={doc.head.cover} name={pictureName(doc.head.cover.src)} onHead={onHead} onChange={() => chooseImage("cover")} onBack={() => select(null)} />
    ) : chosenBlock ? (
      <PageInspector
        doc={page}
        selected={selected}
        onChange={onPage}
        onSelect={select}
        forms={forms}
        companyAccent={look.companyAccent}
        company={look.company}
        onChooseImage={chooseImage}
        onOpenSettings={() => setSettingsOpen(true)}
        onMakeForm={makeForm}
        formHref={(id) => `/forms/${id}`}
        guides={guides}
        onMakeGuide={makeGuide}
        onGuideFiled={guideFiled}
        guideHref={(id) => `/guides/${id}`}
        quotes={props.quotes}
        images={images}
        kinds={KINDS}
        wholeLabel="The post"
        captions
      />
    ) : (
      <div className="growth-ins">
        <InspectorHead icon="notebook-text" kicker="Post" title="The whole post" />
        <p className="growth-muted growth-inspector-about">Select a block to change it. Who wrote the post and where it is listed are here; its address, search and sharing are in Post settings.</p>
        <section className="growth-ins-sec">
          <BylineSection doc={doc} images={images} me={props.me} company={look.company.name} onHead={onHead} heading={false} nameId="post-byline-name" />
        </section>
        <section className="growth-ins-sec">
          <CategoriesSection doc={doc} categories={categories} onHead={onHead} onMake={makeCategory} heading={false} />
        </section>
        <section className="growth-ins-sec">
          <Button type="button" size="sm" onClick={() => setSettingsOpen(true)}>
            <Icon name="settings-2" />
            Address, search and sharing
          </Button>
        </section>
      </div>
    );

  const shownAddress = `${look.prefix}${slug}`;
  const postCanvas = (
    <PageCanvas
      doc={page}
      page={ctx}
      selected={chosenBlock ? selected : null}
      onSelect={select}
      onChange={onPage}
      onInsertAt={(index) => {
        setInsertAt(index);
        setStartTab("blocks");
        if (narrow) setSheet("blocks");
      }}
      onDropAt={(index, type) => KIND_TYPES.has(type) && add(type as PostBlockType, index)}
      onActivateText={(editor, kind, blockId) => {
        setActive({ editor, kind });
        setSelected(blockId);
      }}
      notes={notes}
      onChooseImage={chooseImage}
      kinds={KINDS}
      label="Post"
      emptyHint="Write under the head, or pick a block on the left."
      footer={false}
      headingClass={postHeadingClass}
      header={blogHeaderHtml(ctx)}
      writing={writing}
      lead={
        <PostHead
          doc={doc}
          ctx={ctx}
          onHead={onHead}
          coverSelected={selected === "cover"}
          onSelectCover={() => select("cover")}
          onChooseCover={() => chooseImage("cover")}
          onEditByline={editByline}
          onChooseCategory={() => setSettingsOpen(true)}
          onIntoBlocks={intoBlocks}
          onActivateText={(editor, kind) => {
            setActive({ editor, kind });
            setSelected(null);
          }}
        />
      }
    />
  );
  const canvas =
    view === "edit" ? (
      <div className="growth-editor-canvas" ref={canvasRef}>
        <FormatBar editor={active?.editor ?? null} kind={active?.kind ?? null} attributeKeys={[]} merge={false} />
        {narrow ? (
          postCanvas
        ) : (
          <div className="growth-page-builder-stage">
            <BrowserWindow
              className="growth-page-builder-window growth-post-window"
              address={
                <>
                  <Icon name="globe" />
                  {shownAddress}
                </>
              }
            >
              {postCanvas}
            </BrowserWindow>
          </div>
        )}
      </div>
    ) : (
      <div className="growth-editor-preview">
        <PreviewFrame
          html={rendered}
          title={`The post as a reader sees it, ${view === "phone" ? "on a phone" : "on a desktop"}`}
          device={view}
          address={view === "desktop" ? shownAddress : undefined}
          caption={view === "phone" ? "A phone, 390 pixels wide. A form posts nothing here." : "A desktop browser. A form posts nothing here."}
        />
      </div>
    );

  const status = !props.save ? <span className="growth-muted">Nothing is saved</span> : saving ? <SyncState tone="busy" /> : saveError ? <SyncState tone="error" /> : dirty ? <span className="growth-muted">Unsaved changes</span> : <SyncState tone="saved" />;
  const primary = primaryAction(props.state, publishAt);
  const saveButton = (
    <Button type="button" variant={props.publish ? "secondary" : "primary"} size="sm" loading={saving} loadingLabel="Saving…" disabled={!props.save} onClick={() => void save()} aria-keyshortcuts="Control+S Meta+S">
      <Icon name="save" />
      Save draft
    </Button>
  );
  const publishButton = props.publish ? (
    <Button type="button" variant="primary" size="sm" loading={publishing} loadingLabel={primary.kind === "schedule" ? "Scheduling…" : "Publishing…"} disabled={saving} onClick={() => void publish()}>
      <Icon name={primary.kind === "schedule" ? "calendar-clock" : "rocket"} />
      {primary.label}
    </Button>
  ) : null;
  // Any person who can use Growth decides a blog post's ask, and only a person opens the editor.
  const mark = props.state ? postStateMark(props.state, true, props.takenDownAt ?? null) : null;
  const word = (w: string) => <span className="growth-page-builder-word">{w}</span>;
  const viewSwitch = (
    <Segmented
      className="growth-page-builder-view"
      label="View"
      size="sm"
      value={view}
      onValueChange={(v) => setView(v as View)}
      options={[
        { value: "edit", label: word("Write"), icon: <Icon name="pen-line" /> },
        { value: "desktop", label: word("Desktop"), icon: <Icon name="monitor" /> },
        { value: "phone", label: word("Phone"), icon: <Icon name="smartphone" /> },
      ]}
    />
  );
  const historyButtons = (
    <span className="growth-actions growth-page-builder-history" role="group" aria-label="History">
      <Tooltip content="Undo">
        <IconButton aria-label="Undo" aria-keyshortcuts="Control+Z Meta+Z" variant="ghost" disabled={history.past.length === 0} onClick={() => setHistory(undo)}>
          <Icon name="undo-2" />
        </IconButton>
      </Tooltip>
      <Tooltip content="Redo">
        <IconButton aria-label="Redo" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z" variant="ghost" disabled={history.future.length === 0} onClick={() => setHistory(redo)}>
          <Icon name="redo-2" />
        </IconButton>
      </Tooltip>
    </span>
  );
  const settingsButton = (
    <Tooltip content="Post settings: its address, categories, byline, search and sharing">
      <IconButton aria-label="Post settings" variant="ghost" onClick={() => setSettingsOpen(true)}>
        <Icon name="settings-2" />
      </IconButton>
    </Tooltip>
  );
  const visitorButton = (
    <Tooltip content="Preview as a visitor">
      <IconButton aria-label="Preview as a visitor" variant="ghost" onClick={openAsVisitor}>
        <Icon name="external-link" />
      </IconButton>
    </Tooltip>
  );
  const name = postName(doc);
  const head = (
    <EditorHead
      name={name}
      state={mark ? <StateMark state={mark.state} label={mark.label} since={mark.since} /> : undefined}
      figures={
        props.liveAddress ? (
          <a className="growth-page-builder-address" href={props.liveAddress} target="_blank" rel="noreferrer">
            <Icon name="globe" size={14} />
            {props.liveAddress.replace(/^https?:\/\//, "")}
          </a>
        ) : undefined
      }
      saved={status}
      actions={
        narrow ? (
          <>
            {saveButton}
            {publishButton}
          </>
        ) : (
          <>
            {historyButtons}
            {viewSwitch}
            <BeforeItGoesLive problems={problems} onShow={show} />
            {settingsButton}
            {visitorButton}
          </>
        )
      }
    />
  );
  const foot = (
    <EditorFoot
      summary={
        <span className="growth-post-foot-address">
          <Icon name="globe" />
          <span className="growth-break">{shownAddress}</span>
        </span>
      }
    >
      {saveButton}
      {publishButton}
    </EditorFoot>
  );

  return (
    <section className="growth-editor growth-page-builder growth-post-editor" aria-label={`Editing ${name}`} data-narrow={narrow || undefined} data-view={view}>
      {head}
      {saveError ? (
        <Alert tone="danger" title="Not saved yet" live="assertive" onDismiss={() => setSaveError(null)}>
          {saveError}
        </Alert>
      ) : null}
      {narrow ? (
        <>
          <div className="growth-page-builder-narrow-tools" role="toolbar" aria-label="View">
            {historyButtons}
            {viewSwitch}
            <BeforeItGoesLive problems={problems} onShow={show} />
            {settingsButton}
            {visitorButton}
          </div>
          <div className="growth-editor-narrow">{canvas}</div>
          <EditorFoot>
            <Button type="button" onClick={() => setSheet("blocks")}>
              <Icon name="blocks" />
              Blocks
            </Button>
            <Button type="button" onClick={() => setSheet("settings")}>
              <Icon name="sliders-horizontal" />
              {chosenBlock ? `${LABEL[chosenBlock.block.type]} settings` : selected === "cover" ? "Cover" : "The post"}
            </Button>
          </EditorFoot>
          <Drawer open={sheet === "blocks"} onClose={() => setSheet(null)} size="sm">
            <DrawerHeader title="Blocks" />
            <div className="growth-sheet-body">{startPane}</div>
          </Drawer>
          <Drawer open={sheet === "settings"} onClose={() => setSheet(null)} size="sm">
            <DrawerHeader title="Settings" />
            <div className="growth-sheet-body">{inspector}</div>
          </Drawer>
        </>
      ) : view !== "edit" ? (
        <>
          <div className="growth-page-builder-preview">{canvas}</div>
          {foot}
        </>
      ) : (
        <>
          <div className="growth-page-builder-body">
            <aside className="growth-page-builder-start" aria-label="Add to the post" ref={startRef}>
              {startPane}
            </aside>
            <div className="growth-page-builder-canvas" role="region" aria-label="Post">
              {canvas}
            </div>
            <aside className="growth-page-builder-end" aria-label={selected === "cover" ? "Cover" : chosenBlock ? "Block" : "The post"}>
              {inspector}
            </aside>
          </div>
          {foot}
        </>
      )}
      <Drawer open={settingsOpen} onClose={() => setSettingsOpen(false)} size="md">
        <DrawerHeader title="Post settings" subtitle="Its address, categories, byline, search and sharing." />
        <div className="growth-stack growth-sheet-body growth-page-settings">
          <AddressSection prefix={look.prefix} slug={slug} onSlug={setSlug} locked={props.addressLocked} />
          <CategoriesSection doc={doc} categories={categories} onHead={onHead} onMake={makeCategory} />
          <BylineSection doc={doc} images={images} me={props.me} company={look.company.name} onHead={onHead} />
          <SharingSection doc={doc} blogName={look.blog.name} address={address} host={look.host} images={images} onSettings={onSettings} />
          {props.publish ? <ScheduleSection value={publishAt} onValue={setPublishAt} /> : null}
        </div>
      </Drawer>
    </section>
  );
}

function CoverPanel({ cover, name, onHead, onChange, onBack }: { cover: Head["cover"]; name?: string; onHead: (patch: Partial<Head>, key?: string) => void; onChange: () => void; onBack: () => void }) {
  return (
    <div className="growth-ins">
      <InspectorHead
        icon="image"
        kicker="The head"
        title="Cover picture"
        aside={
          <Button type="button" size="xs" variant="ghost" onClick={onBack}>
            <Icon name="sliders-horizontal" /> The post
          </Button>
        }
      />
      <p className="growth-muted growth-inspector-about">The picture at the top of the post, and its link card unless Post settings names another.</p>
      <div className="growth-ins-picture">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={cover.src} alt="" />
        <div className="growth-ins-picture-words">
          <span className="growth-ins-picture-name">{name || "A picture"}</span>
          <div className="growth-actions">
            <Button type="button" size="xs" variant="ghost" onClick={onChange}>
              <Icon name="image" />
              Change it
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => onHead({ cover: { src: "", alt: "", caption: "" } })}>
              Take it out
            </Button>
          </div>
        </div>
      </div>
      <Field label="Alt text" required hint="What the picture shows, for a reader who never sees it: a screen reader reads it aloud.">
        <Textarea value={cover.alt} maxLength={300} rows={2} autoGrow onValueChange={(v) => onHead({ cover: { ...cover, alt: v } }, "cover.alt")} />
      </Field>
      <Field label="Caption" optional hint="A line under the picture that every reader sees.">
        <Textarea value={cover.caption} maxLength={200} rows={2} autoGrow onValueChange={(v) => onHead({ cover: { ...cover, caption: v.replace(/\s*\n\s*/g, " ") } }, "cover.caption")} />
      </Field>
    </div>
  );
}
