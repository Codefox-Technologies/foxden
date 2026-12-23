"use client";

import NextLink from "next/link";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Editor } from "@tiptap/core";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, useHeld } from "@/components/shell/answers";
import { BlockOutline, focusBlock } from "@/packages/brand/react/BlockCanvas";
import { Button, IconButton } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { SyncState } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Alert, Count } from "@/packages/brand/react/Notice";
import { Popover, PopoverContent, PopoverTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { BrowserWindow, PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { TabPanel, Tabs } from "@/packages/brand/react/Tabs";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { StateMark } from "@/components/moments/StateMark";
import { pageStateMark } from "@/components/pages/states";
import { EditorFoot, EditorHead } from "@/components/shell/EditorChrome";
import { record, redo, startHistory, undo, type History } from "@/components/email-editor/editor-state";
import { FormatBar } from "@/components/email-editor/FormatBar";
import { ImageLibrary, type LibraryImage } from "@/components/email-editor/Palette";
import type { RichKind } from "@/components/email-editor/RichText";
import type { Problem } from "@/lib/design/document";
import { checkPage, newPageBlock, PAGE_BLOCK_KINDS, PAGE_BLOCK_LABEL, PAGE_LIMITS, plainWords, type FormFacts, type GuideFacts, type PageBlockType, type PageDocument, type QuotableWords } from "@/lib/pages/document";
import type { GuideView } from "@/lib/guides/views";
import type { PageState } from "@/lib/pages/words";
import { renderPage, type FormView, type PageContext } from "@/lib/pages/render";
import { PageCanvas } from "./PageCanvas";
import { PageInspector } from "./PageInspector";
import { PAGE_BLOCK_ICONS, PagePalette } from "./PagePalette";
import { AddressSection, FooterSection, LookSection, SharingSection } from "./PageSettings";
import { findPageBlock, insertPageBlock, topOfPage, updatePageBlock, wordsInto } from "./page-state";
import { BLOCK_ROLE, BlockStudio, type BlockProposalView, type BlockStudioProps } from "@/components/studio/BlockStudio";
import { SuggestPageWords } from "@/components/studio/SuggestPageWords";
import { MakePicture } from "@/components/studio/MakePicture";
import { aiAlt, type PictureShape } from "@/lib/studio/words";
import "@/components/pages/pages.css";
import { useLeaveGuard } from "@/components/shell/useLeaveGuard";

/**
 * Everything the person does is one document in one history; Save sends it to the screen's action, which
 * reads it again through the same rules a tool would. Save never changes the live page.
 */

export interface PageLook {
  company: { name: string; address: string | null; logoUrl: string | null };
  companyAccent: string | null;
  baseUrl: string;
  /** As a visitor types it: "growth.example.com/l/". */
  prefix: string;
  host: string;
  pampasOrigin: string | null;
  confirmationCanGo: boolean;
  /** The people here, while Arctic is linked. Empty or absent, the block is not offered. */
  bookingPeople?: ReadonlyArray<{ id: string; name: string }>;
}

export interface PageSave {
  document: PageDocument;
  name: string;
  slug: string;
  domainId: string | null;
  isHome: boolean;
  base?: string;
  /** A studio block draft used since the last save: marked used once this save succeeds. */
  studioDraftId?: string;
}

export interface PageEditorProps {
  pageId: string;
  /** `base` is its draft's last change (ISO), which a save sends so it never overwrites a newer one. */
  initial: { document: PageDocument; name: string; slug: string; domainId?: string | null; isHome?: boolean; base?: string };
  domains?: ReadonlyArray<{ id: string; host: string }>;
  look: PageLook;
  /** Live forms of kind growth, and the facts of every form a block names. */
  forms: FormView[];
  formFacts: FormFacts[];
  images: LibraryImage[];
  state?: PageState;
  /** When a page that was live was taken down, so its mark says it (never "Draft"). */
  takenDownAt?: string | null;
  /** Null while it is not live. */
  liveAddress?: string | null;
  /** The last 30 days once it has been live; null before. */
  figures?: { views: number; signups: number; per100: number | null } | null;
  recordHref?: string;
  /** Why the address cannot change now (the page is live), or null. */
  addressLocked: string | null;
  /** Absent, nothing is saved and Save says so. */
  save?: (input: PageSave) => Promise<ActionState & { base?: string }>;
  makeForm?: () => Promise<{ form?: FormView; facts?: FormFacts; error?: string }>;
  guides?: GuideView[];
  guideFacts?: GuideFacts[];
  makeGuide?: (name: string) => Promise<{ guide?: GuideView; facts?: GuideFacts; error?: string }>;
  readGuide?: (id: string) => Promise<{ guide?: GuideView; facts?: GuideFacts; error?: string }>;
  openSettings?: boolean;
  /** Only words the customer agreed to. */
  quotes?: readonly QuotableWords[];
  /**
   * Why each testimonial a wall names that cannot be shown is missing, drawn in its place in the editor
   * only.
   */
  wallGaps?: Readonly<Record<string, string>>;
  /** Only while the studio would draft. */
  blockStudio?: Pick<BlockStudioProps, "tabs" | "pick" | "inbox"> & {
    write: (input: { blockId: string; brief: string; materialIds: string[]; document: PageDocument; attempt: string }) => ReturnType<BlockStudioProps["write"]>;
    discard: (draftId: string) => Promise<{ error?: string }>;
  };
  /** Only while the studio's helpers would answer. */
  suggestWords?: (input: { document: PageDocument }) => Promise<{ error?: string; pairs?: Array<{ title: string; description: string }> }>;
  /** A block draft opened from its own page (`?studio=`): it shows on its block at once. */
  initialProposal?: BlockProposalView | null;
  /** Only while Foxden Admin's AI would make one; `say` ends a made picture's alt text "Made with AI.". */
  pictures?: { make: (input: { description: string; shape: PictureShape; attempt?: string }) => Promise<ActionState & { image?: LibraryImage; attempt?: string; keepAttempt?: boolean }>; say: boolean };
  ideas?: Readonly<Record<string, { description: string; shape: PictureShape }>>;
  depth?: { topics: ReadonlyArray<{ id: string; name: string; archived: boolean }>; menu: PageContext["menu"]; menuHref: string; remembers: boolean };
  /**
   * A test's variant tabs. Given, the editor edits that variant's draft: the name and address stay the
   * page's, and Save keeps the draft alone.
   */
  variantBar?: ReactNode;
  /** Why the page's name cannot be changed here (a variant other than A: `variantLocks`), or null. */
  nameLocked?: string | null;
}

type View = "edit" | "desktop" | "phone";

const NARROW = "(max-width: 760px)";
const subscribeNarrow = (listener: () => void) => {
  const list = window.matchMedia(NARROW);
  list.addEventListener("change", listener);
  return () => list.removeEventListener("change", listener);
};
const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable);

export function PageEditor(props: PageEditorProps) {
  const { look } = props;
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches, () => false);
  const [history, setHistory] = useState<History<PageDocument>>(() => startHistory(props.initial.document));
  const doc = history.doc;
  const [name, setName] = useState(props.initial.name);
  const [slug, setSlug] = useState(props.initial.slug);
  const [domainId, setDomainId] = useState<string | null>(props.initial.domainId ?? null);
  const [isHome, setIsHome] = useState(props.initial.isHome ?? false);
  const domain = props.domains?.find((d) => d.id === domainId) ?? null;
  const prefix = domain ? `${domain.host}/` : look.prefix;
  const [forms, setForms] = useState(props.forms);
  const [facts, setFacts] = useState(props.formFacts);
  const [guides, setGuides] = useState(props.guides ?? []);
  const [guideFacts, setGuideFacts] = useState(props.guideFacts ?? []);
  const [selected, setSelected] = useState<string | null>(null);
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const [view, setView] = useState<View>("edit");
  const [startTab, setStartTab] = useState<"blocks" | "images">("blocks");
  const [imageTarget, setImageTarget] = useState<string | null>(null);
  const [images, setImages] = useState(props.images);
  const [active, setActive] = useState<{ editor: Editor; kind: RichKind; blockId: string } | null>(null);
  const [sheet, setSheet] = useState<"blocks" | "settings" | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(props.openSettings ?? false);
  const [savedAs, setSavedAs] = useState(() =>
    JSON.stringify({ doc: props.initial.document, name: props.initial.name, slug: props.initial.slug, domainId: props.initial.domainId ?? null, isHome: props.initial.isHome ?? false }),
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [base, setBase] = useState(props.initial.base);
  // Until Use it or Keep mine; and the draft used since the last save, which Save marks.
  const [proposal, setProposal] = useState<BlockProposalView | null>(props.initialProposal ?? null);
  const [usedDraft, setUsedDraft] = useState<string | null>(null);
  const [settling, setSettling] = useState(false);
  const held = useHeld(settling);
  const canvasRef = useRef<HTMLDivElement>(null);

  const dirty = JSON.stringify({ doc, name, slug, domainId, isHome }) !== savedAs;
  const change = useCallback((next: PageDocument, key?: string) => setHistory((h) => record(h, next, key)), []);

  // The same renderer the server serves with, a beat behind the typing.
  const page: PageContext = useMemo(
    () => ({
      name: name.trim() || "Untitled page",
      company: look.company,
      companyAccent: look.companyAccent,
      baseUrl: look.baseUrl,
      address: `https://${prefix}${domain && isHome ? "" : slug}`,
      pageId: props.pageId,
      forms: Object.fromEntries(forms.map((f) => [f.id, f])),
      guides: Object.fromEntries(guides.map((g) => [g.id, g])),
      pampasOrigin: look.pampasOrigin,
      images: Object.fromEntries(images.map((i) => [i.src, { width: i.width, height: i.height }])),
      testimonials: Object.fromEntries((props.quotes ?? []).map((q) => [q.id, { words: q.words, name: q.name ?? q.by, detail: q.detail ?? "" }])),
      wallGaps: props.wallGaps,
      menu: props.depth?.menu ?? null,
    }),
    [name, slug, prefix, domain, isHome, look, forms, guides, images, props.pageId, props.quotes, props.wallGaps, props.depth],
  );
  const shown = useDeferredValue(doc);
  const pageFacts = useMemo(
    () => ({
      forms: new Map(facts.map((f) => [f.id, f])),
      guides: new Map(guideFacts.map((g) => [g.id, g])),
      confirmationCanGo: look.confirmationCanGo,
      pampasOrigin: look.pampasOrigin,
      pageOrigin: new URL(look.baseUrl).origin,
      booking: { linked: Boolean(look.bookingPeople?.length), people: new Map((look.bookingPeople ?? []).map((p) => [p.id, { name: p.name }])) },
      ...(props.depth ? { topics: new Map(props.depth.topics.map((t) => [t.id, { name: t.name, archived: t.archived }])), menuLive: Boolean(props.depth.menu?.length), remembers: props.depth.remembers } : {}),
    }),
    [facts, guideFacts, look, props.depth],
  );
  const problems = useMemo(() => checkPage(shown, { facts: pageFacts }).problems, [shown, pageFacts]);
  const rendered = useMemo(() => (view === "edit" ? "" : renderPage(shown, page, { preview: true, noScript: true }).html), [view, shown, page]);
  const notes = useMemo(() => {
    const out = new Map<string, string>();
    for (const p of problems) if (p.blockId && !out.has(p.blockId)) out.set(p.blockId, p.level === "fix" ? "Fix before it goes live" : "Left out until finished");
    return out;
  }, [problems]);

  // A selection whose block went away (Undo, a removal) lets go.
  useEffect(() => {
    if (selected && selected !== "footer" && !findPageBlock(doc, selected)) setSelected(null);
  }, [doc, selected]);

  const save = useCallback(async (): Promise<boolean> => {
    if (saving || !props.save) return false;
    setSaving(true);
    setSaveError(null);
    const snapshot = JSON.stringify({ doc, name, slug, domainId, isHome });
    try {
      const done = await answerOf(props.save({ document: doc, name, slug, domainId, isHome: Boolean(domain) && isHome, base, ...(usedDraft ? { studioDraftId: usedDraft } : {}) }));
      if (done.error) {
        setSaveError(done.error);
        toastError("Not saved", done.error);
        return false;
      }
      if (done.base) setBase(done.base);
      setSavedAs(snapshot);
      setUsedDraft(null);
      return true;
    } finally {
      setSaving(false);
    }
  }, [doc, name, slug, domainId, isHome, domain, base, props, saving, usedDraft]);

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

  useLeaveGuard(dirty && Boolean(props.save), "page");

  const insertIndex = (): number => {
    if (insertAt !== null) return insertAt;
    const top = topOfPage(doc, selected);
    const at = top ? doc.blocks.findIndex((b) => b.id === top) : -1;
    return at >= 0 ? at + 1 : doc.blocks.length;
  };
  const where = insertAt !== null ? `Adds at position ${insertAt + 1}.` : topOfPage(doc, selected) ? "Adds after the chosen block." : "Adds at the end of the page.";

  const add = (type: PageBlockType, index = insertIndex()) => {
    const block = newPageBlock(type);
    // A new sign-up block starts on the first form there is, so it shows something at once.
    if (block.type === "form" && forms[0]) block.formId = forms[0].id;
    // The first guide that takes requests, or the first there is.
    if (block.type === "guide") block.guideId = (guides.find((g) => g.state === "open") ?? guides[0])?.id ?? "";
    change(insertPageBlock(doc, index, block));
    setInsertAt(null);
    setSelected(block.id);
    setView("edit");
    setSheet(null);
    if (type === "image") {
      setImageTarget(block.id);
      setStartTab("images");
      if (narrow) setSheet("blocks");
    }
    requestAnimationFrame(() => focusBlock(canvasRef.current, block.id));
  };

  // Only for a place that has no alt text.
  const madeAlt = (image: LibraryImage) => (image.madeByAi && image.description ? aiAlt(image.description, props.pictures?.say ?? false, PAGE_LIMITS.alt) : "");
  /**
   * A hero behind or below its words a banner, beside them square or portrait; a full-width image wide, a
   * narrower one or a column's square.
   */
  const shapesFor = (blockId: string | null): PictureShape[] => {
    const found = blockId ? findPageBlock(doc, blockId) : null;
    const b = found?.block;
    if (b?.type === "hero") return b.layout === "beside" ? ["square", "portrait"] : ["banner"];
    if (b?.type === "image") return found!.parent || b.width !== 100 ? ["square"] : ["wide"];
    return ["wide", "square"];
  };
  const pickImage = (image: LibraryImage) => placeImage(image, imageTarget);
  const placeImage = (image: LibraryImage, targetId: string | null) => {
    const target = targetId ? findPageBlock(doc, targetId)?.block : null;
    const alt = madeAlt(image);
    if (target && target.type === "image") {
      change(updatePageBlock(doc, target.id, (b) => ({ ...b, src: image.src, ...(alt && !target.alt ? { alt } : {}) }) as typeof target));
      setSelected(target.id);
    } else if (target && target.type === "hero") {
      change(updatePageBlock(doc, target.id, (b) => ({ ...b, image: { ...target.image, src: image.src, ...(alt && !target.image.alt ? { alt } : {}) } }) as typeof target));
      setSelected(target.id);
    } else {
      const block = { ...(newPageBlock("image") as Extract<PageDocument["blocks"][number], { type: "image" }>), src: image.src, ...(alt ? { alt } : {}) };
      change(insertPageBlock(doc, insertIndex(), block));
      setInsertAt(null);
      setSelected(block.id);
    }
    setImageTarget(null);
    setStartTab("blocks");
    setSheet(null);
    setView("edit");
  };
  const chooseImage = (blockId: string) => {
    setImageTarget(blockId);
    setSelected(blockId);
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
    requestAnimationFrame(() => focusBlock(canvasRef.current, topOfPage(doc, id) ?? id));
  };

  /** In a tab of its own: nothing is saved and nothing posts. */
  const openAsVisitor = () => {
    const html = renderPage(doc, page, { preview: true }).html;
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

  const imageTargetWords =
    imageTarget && findPageBlock(doc, imageTarget)
      ? "Pressing a picture puts it in the chosen block."
      : `Pressing a picture adds it ${insertAt !== null ? `at position ${insertAt + 1}` : topOfPage(doc, selected) ? "after the chosen block" : "at the end of the page"}.`;

  const outline = [
    ...doc.blocks.map((b) => ({ id: b.id, label: (b.type === "heading" && plainWords(b.content).trim()) || PAGE_BLOCK_LABEL[b.type], icon: <Icon name={PAGE_BLOCK_ICONS[b.type]} /> })),
    { id: "footer", label: "Footer", icon: <Icon name="minus" /> },
  ];
  const selectedTop = selected && selected !== "footer" ? topOfPage(doc, selected) : null;
  const reach = (id: string) => {
    setView("edit");
    select(id);
    setSheet(null);
    requestAnimationFrame(() => {
      if (id === "footer") canvasRef.current?.querySelector(".growth-page-footer")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      else focusBlock(canvasRef.current, id);
    });
  };

  /**
   * The proposal's words go into the block as it is open now (Undo takes them back); Save keeps them and
   * marks the draft used.
   */
  const useProposal = () => {
    if (!proposal) return;
    const open = doc.blocks.find((b) => b.id === proposal.blockId);
    if (open) change(updatePageBlock(doc, open.id, () => wordsInto(open, proposal.block)));
    setUsedDraft(proposal.draftId);
    setProposal(null);
    toast("The studio's words are in the block. Save to keep them.", { tone: "success" });
  };
  /** The block stays as it is and the draft is discarded. */
  const keepMine = async () => {
    if (!proposal || !props.blockStudio) return;
    setSettling(true);
    try {
      const done = await answerOf(props.blockStudio.discard(proposal.draftId));
      if (done.error) toastError("Not discarded", done.error);
      else setProposal(null);
    } finally {
      setSettling(false);
    }
  };
  const selectedBlock = selected ? doc.blocks.find((b) => b.id === selected) : undefined;
  const studioFoot =
    props.blockStudio && selectedBlock && BLOCK_ROLE[selectedBlock.type] ? (
      <BlockStudio
        key={selectedBlock.id}
        block={selectedBlock}
        proposal={proposal?.blockId === selectedBlock.id ? proposal : null}
        write={(input) => props.blockStudio!.write({ ...input, blockId: selectedBlock.id, document: doc })}
        onProposal={setProposal}
        onUse={useProposal}
        onKeep={() => void keepMine()}
        busy={settling}
        tabs={props.blockStudio.tabs}
        pick={props.blockStudio.pick}
        {...(props.blockStudio.inbox ? { inbox: props.blockStudio.inbox } : {})}
      />
    ) : undefined;

  const openIdeas = Object.entries(props.ideas ?? {}).filter(([id]) => {
    const b = findPageBlock(doc, id)?.block;
    return (b?.type === "hero" && !b.image.src) || (b?.type === "image" && !b.src);
  });
  const makeIt = (id: string, idea: { description: string; shape: PictureShape }) =>
    props.pictures ? (
      <MakePicture
        make={props.pictures.make}
        label="Make it"
        goes="page"
        shapes={shapesFor(id)}
        seed={idea}
        onMade={(image) => {
          setImages((list) => [image, ...list]);
          placeImage(image, id);
        }}
      />
    ) : null;
  const canvasIdeas = Object.fromEntries(
    openIdeas.map(([id, idea]) => [
      id,
      <div key={id} className="growth-page-empty growth-page-idea">
        <Icon name="image" />
        <span>
          <span className="growth-press-idea-label">Picture idea</span> {idea.description}
        </span>
        {makeIt(id, idea) ?? (
          <Button type="button" size="sm" onClick={() => chooseImage(id)}>
            Choose a picture
          </Button>
        )}
      </div>,
    ]),
  );

  const startPane = (
    <Tabs label="Add to the page" variant="pills" size="sm" value={startTab} onValueChange={(v) => setStartTab(v as "blocks" | "images")} items={[{ value: "blocks", label: "Blocks" }, { value: "images", label: "Images", count: images.length }]}>
      <TabPanel value="blocks">
        <div className="growth-page-builder-blocks">
          <section className="growth-page-builder-part" aria-labelledby="growth-page-builder-on-page">
            <h2 id="growth-page-builder-on-page" className="growth-page-builder-label">
              On this page
            </h2>
            <BlockOutline label="On this page" blocks={outline} selected={selectedTop ?? (selected === "footer" ? "footer" : null)} onSelect={reach} />
          </section>
          <section className="growth-page-builder-part" aria-labelledby="growth-page-builder-add">
            <h2 id="growth-page-builder-add" className="growth-page-builder-label">
              Add a block
            </h2>
            {/* Book a time is offered only while Arctic is linked: without it the button has nowhere to go. */}
            <PagePalette where={where} onInsert={(type) => add(type)} kinds={look.bookingPeople?.length ? PAGE_BLOCK_KINDS : PAGE_BLOCK_KINDS.filter((k) => k.type !== "booking")} />
          </section>
        </div>
      </TabPanel>
      <TabPanel value="images">
        <ImageLibrary
          images={images}
          target={imageTargetWords}
          onUploaded={(image) => setImages((list) => [image, ...list])}
          onPick={pickImage}
          ideas={props.pictures ? openIdeas.map(([id, idea]) => ({ id, words: idea.description, action: makeIt(id, idea) })) : undefined}
          actions={
            props.pictures ? (
              <MakePicture
                key={imageTarget ?? "new"}
                make={props.pictures.make}
                goes="page"
                shapes={shapesFor(imageTarget)}
                onMade={(image) => {
                  setImages((list) => [image, ...list]);
                  pickImage(image);
                }}
              />
            ) : undefined
          }
        />
      </TabPanel>
    </Tabs>
  );
  const inspector = (
    <PageInspector
      doc={doc}
      selected={selected}
      onChange={change}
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
      figures={props.figures}
      foot={studioFoot}
      topics={props.depth?.topics.filter((t) => !t.archived)}
      menuHref={props.depth?.menuHref}
      bookingPeople={look.bookingPeople}
    />
  );
  const shownAddress = `${prefix}${domain && isHome ? "" : slug}`;
  const pageCanvas = (
    <PageCanvas
      doc={doc}
      page={page}
      selected={selected}
      onSelect={select}
      onChange={change}
      onInsertAt={(index) => {
        setInsertAt(index);
        setStartTab("blocks");
        if (narrow) setSheet("blocks");
      }}
      onDropAt={(index, type) => add(type, index)}
      onActivateText={(editor, kind, blockId) => {
        setActive({ editor, kind, blockId });
        setSelected(blockId);
      }}
      notes={notes}
      onChooseImage={chooseImage}
      ideas={canvasIdeas}
      proposed={
        proposal && doc.blocks.some((b) => b.id === proposal.blockId)
          ? {
              blockId: proposal.blockId,
              block: proposal.block,
              actions: (
                <>
                  <Button type="button" size="xs" {...held("use", useProposal)}>
                    Use it
                  </Button>
                  <Button type="button" size="xs" variant="ghost" className="growth-page-proposal-keep" {...held("keep", () => void keepMine())}>
                    Keep mine
                  </Button>
                </>
              ),
            }
          : null
      }
    />
  );
  const canvas =
    view === "edit" ? (
      <div className="growth-editor-canvas" ref={canvasRef}>
        <FormatBar editor={active?.editor ?? null} kind={active?.kind ?? null} attributeKeys={[]} merge={false} />
        {narrow ? (
          pageCanvas
        ) : (
          <div className="growth-page-builder-stage">
            <BrowserWindow
              className="growth-page-builder-window"
              address={
                <>
                  <Icon name="globe" />
                  {shownAddress}
                </>
              }
            >
              {pageCanvas}
            </BrowserWindow>
          </div>
        )}
      </div>
    ) : (
      <div className="growth-editor-preview">
        <PreviewFrame
          html={rendered}
          title={`The page as a visitor sees it, ${view === "phone" ? "on a phone" : "on a desktop"}`}
          device={view}
          address={view === "desktop" ? shownAddress : undefined}
          caption={view === "phone" ? "A phone, 390 pixels wide. The form posts nothing here." : "A desktop browser. The form posts nothing here."}
        />
      </div>
    );

  const status = !props.save ? <span className="growth-muted">Nothing is saved</span> : saving ? <SyncState tone="busy" /> : saveError ? <SyncState tone="error" /> : dirty ? <span className="growth-muted">Unsaved changes</span> : <SyncState tone="saved" />;
  const saveButton = (
    <Button type="button" variant="primary" size="sm" loading={saving} loadingLabel="Saving…" disabled={!props.save} onClick={() => void save()} aria-keyshortcuts="Control+S Meta+S">
      <Icon name="save" />
      Save
    </Button>
  );
  // Any person who can use Growth decides a page's ask, and only a person opens the editor.
  const mark = props.state ? pageStateMark(props.state, true, props.takenDownAt ?? null) : null;
  const n = (value: number) => value.toLocaleString("en-GB");
  // Said to a screen reader, and shown beside each mark only where the head has room (pages.css).
  const word = (w: string) => <span className="growth-page-builder-word">{w}</span>;
  const viewSwitch = (
    <Segmented
      className="growth-page-builder-view"
      label="View"
      size="sm"
      value={view}
      onValueChange={(v) => setView(v as View)}
      options={[
        { value: "edit", label: word("Edit"), icon: <Icon name="pen-line" /> },
        { value: "desktop", label: word("Desktop"), icon: <Icon name="monitor" /> },
        { value: "phone", label: word("Phone"), icon: <Icon name="smartphone" /> },
      ]}
    />
  );
  const history_ = (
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
    <Tooltip content="Page settings: its address, search and sharing, look and footer">
      <IconButton aria-label="Page settings" variant="ghost" onClick={() => setSettingsOpen(true)}>
        <Icon name="settings-2" />
      </IconButton>
    </Tooltip>
  );
  const visitorButton = (
    <Tooltip content="Open as a visitor sees it">
      <IconButton aria-label="Open as a visitor sees it" variant="ghost" onClick={openAsVisitor}>
        <Icon name="external-link" />
      </IconButton>
    </Tooltip>
  );
  const saveControl = props.save ? saveButton : <Tooltip content="A prototype: nothing here is saved">{saveButton}</Tooltip>;
  const pageName = name.trim() || "Untitled page";
  const head = (
    <EditorHead
      name={props.recordHref ? <NextLink href={props.recordHref} className="growth-page-builder-name">{pageName}</NextLink> : pageName}
      state={mark ? <StateMark state={mark.state} label={mark.label} since={mark.since} /> : undefined}
      figures={
        props.liveAddress || props.figures ? (
          <>
            {props.liveAddress ? (
              <a className="growth-page-builder-address" href={props.liveAddress} target="_blank" rel="noreferrer">
                <Icon name="globe" size={14} />
                {props.liveAddress.replace(/^https?:\/\//, "")}
              </a>
            ) : null}
            {props.figures ? (
              <span className="growth-page-builder-figures" title="The last 30 days">
                <span>
                  <b>{n(props.figures.views)}</b> {props.figures.views === 1 ? "view" : "views"}
                </span>
                <span>
                  <b>{n(props.figures.signups)}</b> {props.figures.signups === 1 ? "sign-up" : "sign-ups"}
                </span>
              </span>
            ) : null}
          </>
        ) : undefined
      }
      saved={status}
      heading={false}
      actions={
        narrow ? (
          saveControl
        ) : (
          <>
            {history_}
            {viewSwitch}
            <BeforeItGoesLive problems={problems} onShow={show} />
            {settingsButton}
            {visitorButton}
            {saveControl}
          </>
        )
      }
    />
  );

  return (
    <section className="growth-editor growth-page-builder" aria-label={`Editing ${name || "the page"}`} data-narrow={narrow || undefined} data-view={view}>
      {head}
      {props.variantBar ?? null}
      <h1 className="fx-sr-only">{pageName}</h1>
      {saveError ? (
        <Alert tone="danger" title="Not saved yet" live="assertive" onDismiss={() => setSaveError(null)}>
          {saveError}
        </Alert>
      ) : null}
      {narrow ? (
        <>
          <div className="growth-page-builder-narrow-tools" role="toolbar" aria-label="View">
            {history_}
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
              {selected && selected !== "footer" ? `${PAGE_BLOCK_LABEL[findPageBlock(doc, selected)?.block.type ?? "text"]} settings` : selected === "footer" ? "Footer" : "The page"}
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
        <div className="growth-page-builder-preview">{canvas}</div>
      ) : (
        <div className="growth-page-builder-body">
          <aside className="growth-page-builder-start" aria-label="Add to the page">
            {startPane}
          </aside>
          <div className="growth-page-builder-canvas" role="region" aria-label="Page">
            {canvas}
          </div>
          <aside className="growth-page-builder-end" aria-label={selected === "footer" ? "Footer" : selected ? "Block" : "The page"}>
            {inspector}
          </aside>
        </div>
      )}
      <Drawer open={settingsOpen} onClose={() => setSettingsOpen(false)} size="md">
        <DrawerHeader title="Page settings" />
        <div className="growth-stack growth-sheet-body growth-page-settings">
          <Field label="Name" required hint={props.nameLocked ?? "Yours to find it by: visitors see the title, not the name."}>
            <Input value={name} maxLength={120} onValueChange={setName} disabled={Boolean(props.nameLocked)} />
          </Field>
          <AddressSection
            prefix={prefix}
            own={look.prefix}
            slug={slug}
            onSlug={setSlug}
            locked={props.addressLocked}
            domains={props.domains ?? []}
            domainId={domainId}
            onDomain={(id) => {
              setDomainId(id);
              if (!id) setIsHome(false);
            }}
            isHome={Boolean(domain) && isHome}
            onHome={setIsHome}
          />
          <SharingSection
            doc={doc}
            name={name}
            host={domain?.host ?? look.host}
            images={images}
            onSettings={(patch, key) => change({ ...doc, settings: { ...doc.settings, ...patch } }, key)}
            makeCard={
              props.pictures ? (
                <MakePicture
                  make={props.pictures.make}
                  goes="page"
                  shapes={["card"]}
                  onMade={(image) => {
                    setImages((list) => [image, ...list]);
                    change({ ...doc, settings: { ...doc.settings, image: image.src } });
                  }}
                />
              ) : undefined
            }
            suggest={props.suggestWords ? <SuggestPageWords document={doc} suggest={props.suggestWords} onUse={(pair) => change({ ...doc, settings: { ...doc.settings, title: pair.title, description: pair.description } })} /> : undefined}
          />
          <LookSection heading doc={doc} companyAccent={look.companyAccent} hasLogo={Boolean(look.company.logoUrl)} onSettings={(patch, key) => change({ ...doc, settings: { ...doc.settings, ...patch } }, key)} />
          <FooterSection heading doc={doc} company={look.company} onSettings={(patch, key) => change({ ...doc, settings: { ...doc.settings, ...patch } }, key)} />
        </div>
      </Drawer>
    </section>
  );
}

export function BeforeItGoesLive({ problems, onShow }: { problems: readonly Problem[]; onShow: (blockId: string) => void }) {
  const fix = problems.filter((p) => p.level === "fix");
  const advice = problems.filter((p) => p.level === "advice");
  const [open, setOpen] = useState(false);
  const row = (p: Problem, i: number) => (
    <li key={`${p.level}-${i}`} className="growth-finding" data-level={p.level}>
      <Icon name={p.level === "fix" ? "circle-alert" : "info"} />
      <div className="growth-stack-tight">
        <span>{p.sentence}</span>
        {p.blockId ? (
          <Button type="button" size="xs" variant="ghost" onClick={() => { setOpen(false); onShow(p.blockId!); }}>
            Show me
          </Button>
        ) : null}
      </div>
    </li>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant={fix.length ? "danger" : "secondary"}>
          <Icon name={fix.length ? "circle-alert" : "list-checks"} />
          Before it goes live
          {fix.length + advice.length > 0 ? <Count value={fix.length || advice.length} tone={fix.length ? "urgent" : "plain"} aria-label={fix.length ? `${fix.length} to fix` : `${advice.length} worth a look`} /> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Before it goes live" side="bottom" align="end" className="growth-findings">
        {problems.length === 0 ? (
          <p className="growth-muted">Nothing to fix and nothing to look at. It is ready to go live.</p>
        ) : (
          <div className="growth-stack">
            {fix.length ? (
              <section className="growth-stack-tight">
                <h3 className="growth-findings-head">To fix before it can go live</h3>
                <ul className="growth-finding-list">{fix.map(row)}</ul>
              </section>
            ) : null}
            {advice.length ? (
              <section className="growth-stack-tight">
                <h3 className="growth-findings-head">Worth a look</h3>
                <ul className="growth-finding-list">{advice.map(row)}</ul>
              </section>
            ) : null}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
