"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import NextLink from "next/link";
import type { Editor } from "@tiptap/core";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, refused } from "@/components/shell/answers";
import { BlockOutline, focusBlock } from "@/packages/brand/react/BlockCanvas";
import { Button, buttonClass, IconButton, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { SyncState } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert, Count } from "@/packages/brand/react/Notice";
import { Popover, PopoverContent, PopoverTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { TabPanel, Tabs } from "@/packages/brand/react/Tabs";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { ToggleButton } from "@/packages/brand/react/Toggle";
import { BLOCK_LABEL, LIMITS, newBlock, type BlockType, type EmailDocument } from "@/lib/design/document";
import { EditorHead } from "@/components/shell/EditorChrome";
import type { Finding } from "@/lib/design/findings";
import { renderDocument } from "@/lib/design/render";
import { StudioEmailDrawer, type StudioEmailProps } from "@/components/studio/StudioEmailDrawer";
import { aiAlt } from "@/lib/studio/words";
import { EmailCanvas, type Look } from "./EmailCanvas";
import { findBlock, insertBlock, record, redo, startHistory, topOf, undo, updateBlock, type History } from "./editor-state";
import { FormatBar } from "./FormatBar";
import { Inspector, type Details } from "./Inspector";
import { BLOCK_ICONS, BlockPalette, ImageLibrary, type LibraryImage } from "./Palette";
import { blockExcerpt } from "./editor-state";
import "./editor.css";
import type { RichKind } from "./RichText";
import { MakePicture } from "@/components/studio/MakePicture";
import { ImportMenu } from "@/components/emails/ImportMenu";
import { ShowAsPicker, showAsKept, showAsRender, showAsSend, showAsWords, type ShowAsState } from "@/components/emails/ShowAs";
import { SuggestSubjects } from "@/components/studio/SuggestSubjects";
import { PracticeAiLine } from "@/components/ai/PracticeAiInEditors";
import type { PictureShape } from "@/lib/studio/words";
import { useLeaveGuard } from "@/components/shell/useLeaveGuard";

/**
 * Everything the person does is one document in one history; Save sends it to the screen's action, which
 * reads it again through the same rules a tool would.
 */

export interface EditorSender {
  id: string;
  name: string;
  email: string;
  isDefault: boolean;
}

export interface EmailEditorProps {
  initial: EmailDocument;
  details?: Details;
  /** With `actions` or `foot` given, Save is not the main action. */
  chrome?: (editor: { dirty: boolean; save: () => Promise<boolean> }) => EditorChromeParts;
  look: Look & { attributeKeys: string[]; bookingPeople?: ReadonlyArray<{ id: string; name: string }> };
  images: LibraryImage[];
  senders: EditorSender[];
  /** The mail service is set up: "Send me a test" can send. */
  mailOn: boolean;
  mailOffWords: string;
  /** Foxden Admin's AI would serve a draft now. */
  aiReady: boolean;
  voice?: boolean;
  /** Given only while Foxden Admin's AI would serve them. */
  suggestSubjects?: (input: { document: EmailDocument; subject: string; attempt?: string }) => Promise<ActionState & { subjects?: Array<{ subject: string; preview: string }>; attempt?: string; keepAttempt?: boolean }>;
  testSubjects?: (first: string, second: string) => Promise<ActionState>;
  aiFast?: boolean;
  /** Given only while Foxden Admin's AI would make one. */
  makeImage?: (input: { description: string; shape: PictureShape; attempt?: string }) => Promise<ActionState & { image?: LibraryImage; attempt?: string; keepAttempt?: boolean }>;
  save: (input: { document: EmailDocument; name?: string; description?: string; subject?: string; /** A studio draft used since the last save, which the save marks used. */ studioDraftId?: string }) => Promise<ActionState>;
  /** `show` and `asContactId` are the preview's Show as. */
  sendTest: (input: { document: EmailDocument; senderId?: string; name?: string; show?: string[] | "every"; asContactId?: string }) => Promise<ActionState>;
  draft: (input: { notes: string; tone: string }) => Promise<ActionState & { document?: EmailDocument; notes?: string[] }>;
  /** In place of Draft with AI, while the studio would draft. */
  studio?: StudioEmailProps;
  /** A made picture's alt text ends "Made with AI." (Settings, Writing). */
  sayAiPictures?: boolean;
}

export interface EditorChromeParts {
  state?: ReactNode;
  figures?: ReactNode;
  actions?: ReactNode;
  notice?: ReactNode;
  foot?: ReactNode;
  /** Save stays the main button though `actions` are given. */
  saveLeads?: boolean;
}

type View = "edit" | "desktop" | "phone";

const subscribeTo = (query: string) => (listener: () => void) => {
  const list = window.matchMedia(query);
  list.addEventListener("change", listener);
  return () => list.removeEventListener("change", listener);
};
/** Where every den screen turns to its phone layout, and the panes become sheets. */
const NARROW = "(max-width: 899px)";
const subscribeNarrow = subscribeTo(NARROW);

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.matches("input, textarea, select") || target.isContentEditable);

export function EmailEditor(props: EmailEditorProps) {
  const { look } = props;
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches, () => false);
  const [history, setHistory] = useState<History>(() => startHistory(props.initial));
  const doc = history.doc;
  const [details, setDetails] = useState<Details | undefined>(props.details);
  const [selected, setSelected] = useState<string | null>(null);
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const [view, setView] = useState<View>("edit");
  const [dark, setDark] = useState(false);
  const [startTab, setStartTab] = useState<"blocks" | "images">("blocks");
  const [imageTarget, setImageTarget] = useState<string | null>(null);
  const [images, setImages] = useState(props.images);
  const [active, setActive] = useState<{ editor: Editor; kind: RichKind; blockId: string } | null>(null);
  const [sheet, setSheet] = useState<"blocks" | "settings" | null>(null);
  const [savedAs, setSavedAs] = useState(() => JSON.stringify({ doc: props.initial, details: props.details }));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // A studio draft used since the last save: the save carries its id, and the journey marks it used.
  const [usedDraft, setUsedDraft] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [showAsState, setShowAs] = useState<ShowAsState>({ kind: "none" });

  const dirty = JSON.stringify({ doc, details }) !== savedAs;
  const change = useCallback((next: EmailDocument, key?: string) => setHistory((h) => record(h, next, key)), []);

  // The same renderer the server sends with, a beat behind the typing.
  const shown = useDeferredValue(doc);
  const subject = details?.subject;
  const hasConditions = (shown.settings.conditions?.length ?? 0) > 0;
  const showAs = useMemo(() => showAsKept(showAsState, shown), [showAsState, shown]);
  const as = useMemo(() => showAsRender(showAs), [showAs]);
  const asLook = useMemo(() => ({ ...look, ...(as.values ? { values: as.values } : {}), ...(as.show ? { show: as.show } : {}) }), [look, as.values, as.show]);
  const rendered = useMemo(
    () => renderDocument(shown, subject !== undefined ? { ...asLook, subject } : asLook, { attributeKeys: new Set(look.attributeKeys) }),
    [shown, asLook, look.attributeKeys, subject],
  );
  // "Before it goes" reads every block, whoever it shows to; the preview draws the one chosen.
  const checked = useMemo(
    () => (hasConditions && showAs.kind !== "every" ? renderDocument(shown, { ...(subject !== undefined ? { ...look, subject } : look), show: "every" }, { attributeKeys: new Set(look.attributeKeys) }) : rendered),
    [hasConditions, showAs.kind, shown, look, subject, rendered],
  );
  const fixes = checked.findings.filter((f) => f.level === "fix");
  const darkHtml = useMemo(() => (dark ? renderDocument(shown, asLook, { forceDark: true }).html : ""), [dark, shown, asLook]);
  const notes = useMemo(() => {
    const out = new Map<string, string>();
    for (const f of checked.findings) if (f.blockId && !out.has(f.blockId)) out.set(f.blockId, f.level === "fix" ? "Fix before saving" : "Left out until finished");
    return out;
  }, [checked.findings]);

  // A selection whose block went away (Undo, a removal) lets go.
  useEffect(() => {
    if (selected && selected !== "footer" && !findBlock(doc, selected)) setSelected(null);
  }, [doc, selected]);

  /** Answers whether it is saved now. */
  const save = useCallback(async (): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    setSaveError(null);
    const snapshot = { doc, details };
    try {
      const done = await answerOf(props.save({ document: doc, ...(details ? { name: details.name, description: details.description, subject: details.subject } : {}), ...(usedDraft ? { studioDraftId: usedDraft } : {}) }));
      if (done.error) {
        setSaveError(done.error);
        toastError("Not saved", done.error);
        return false;
      }
      setSavedAs(JSON.stringify(snapshot));
      setUsedDraft(null);
      return true;
    } finally {
      setSaving(false);
    }
  }, [doc, details, props, saving, usedDraft]);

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
      const field = typing(event.target) && !(event.target as HTMLElement).isContentEditable;
      if (field) return;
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

  useLeaveGuard(dirty, "email");

  /** The insert point last pressed, else after the chosen block, else at the end. */
  const insertIndex = (): number => {
    if (insertAt !== null) return insertAt;
    const top = topOf(doc, selected);
    const at = top ? doc.blocks.findIndex((b) => b.id === top) : -1;
    return at >= 0 ? at + 1 : doc.blocks.length;
  };
  const where = insertAt !== null ? `Adds at position ${insertAt + 1}.` : topOf(doc, selected) ? "Adds after the chosen block." : "Adds at the end of the email.";

  const add = (type: BlockType, index = insertIndex()) => {
    const block = newBlock(type);
    change(insertBlock(doc, index, block));
    setInsertAt(null);
    setSelected(block.id);
    setView("edit");
    setSheet(null);
    if (type === "image") {
      setImageTarget(block.id);
      setStartTab("images");
      if (narrow) setSheet("blocks");
    }
    // The new block takes the keyboard, so typing or Alt with the arrows goes on from it.
    requestAnimationFrame(() => focusBlock(canvasRef.current, block.id));
  };

  const pickImage = (image: LibraryImage) => {
    const target = imageTarget && findBlock(doc, imageTarget)?.block;
    // The description becomes alt text only where the block has none, ending "Made with AI." while the
    // company says so.
    const alt = image.madeByAi && image.description ? aiAlt(image.description, props.sayAiPictures ?? false, LIMITS.alt) : "";
    if (target && target.type === "image") {
      change(updateBlock(doc, target.id, (b) => ({ ...b, src: image.src, ...(alt && !target.alt ? { alt } : {}) }) as typeof target));
      setSelected(target.id);
      setImageTarget(null);
    } else {
      const block = { ...(newBlock("image") as Extract<EmailDocument["blocks"][number], { type: "image" }>), src: image.src, alt };
      change(insertBlock(doc, insertIndex(), block));
      setInsertAt(null);
      setSelected(block.id);
    }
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

  const imageTargetWords =
    imageTarget && findBlock(doc, imageTarget)
      ? "Pressing a picture puts it in the chosen image block."
      : `Pressing a picture adds it ${insertAt !== null ? `at position ${insertAt + 1}` : topOf(doc, selected) ? "after the chosen block" : "at the end of the email"}.`;

  const startPane = (
    <Tabs label="Add to the email" variant="pills" size="sm" value={startTab} onValueChange={(v) => setStartTab(v as "blocks" | "images")} items={[{ value: "blocks", label: "Blocks" }, { value: "images", label: "Images", count: images.length }]}>
      <TabPanel value="blocks">
        <div className="growth-email-sec">
          <h3 className="growth-ins-label">In this email</h3>
          <BlockOutline
            label="In this email"
            blocks={[
              ...doc.blocks.map((b) => ({ id: b.id, label: (b.type === "heading" && blockExcerpt(b)) || BLOCK_LABEL[b.type], icon: <Icon name={BLOCK_ICONS[b.type]} /> })),
              { id: "footer", label: "Footer", icon: <Icon name="rows-3" /> },
            ]}
            selected={topOf(doc, selected) ?? (selected === "footer" ? "footer" : null)}
            onSelect={(id) => {
              select(id);
              setView("edit");
              if (id !== "footer") requestAnimationFrame(() => focusBlock(canvasRef.current, id));
            }}
          />
        </div>
        <div className="growth-email-sec">
          <h3 className="growth-ins-label">Add a block</h3>
          <BlockPalette where={where} onInsert={(type) => add(type)} />
        </div>
      </TabPanel>
      <TabPanel value="images">
        <ImageLibrary
          images={images}
          target={imageTargetWords}
          onUploaded={(image) => setImages((list) => [image, ...list])}
          onPick={pickImage}
          actions={
            props.makeImage ? (
              <MakePicture
                make={props.makeImage}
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
    <Inspector
      doc={doc}
      selected={selected}
      onChange={change}
      onSelect={select}
      details={details}
      onDetails={setDetails}
      companyAccent={look.companyAccent}
      company={look.company}
      hasLogo={Boolean(look.company.logoUrl)}
      onChooseImage={chooseImage}
      subjectAside={
        props.suggestSubjects && props.aiFast && details?.subject !== undefined ? (
          <SuggestSubjects
            document={doc}
            subject={details.subject}
            suggest={props.suggestSubjects}
            test={props.testSubjects}
            onUse={(pair) => {
              setDetails((d) => (d ? { ...d, subject: pair.subject } : d));
              if (pair.preview) change({ ...doc, settings: { ...doc.settings, preheader: pair.preview } }, "preheader");
            }}
          />
        ) : undefined
      }
    />
  );
  const canvas =
    view === "edit" ? (
      <div className="growth-editor-canvas" ref={canvasRef}>
        <FormatBar editor={active?.editor ?? null} kind={active?.kind ?? null} attributeKeys={look.attributeKeys} bookingPeople={look.bookingPeople} />
        <EmailCanvas
          doc={doc}
          look={look}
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
        />
      </div>
    ) : (
      <div className="growth-editor-preview">
        <PreviewFrame
          html={dark ? darkHtml : rendered.html}
          title={`The email as a reader sees it, ${view === "phone" ? "on a phone" : "on a desktop"}${dark ? ", in the dark" : ""}`}
          device={view}
          scheme={dark ? "dark" : "light"}
          caption={`${view === "phone" ? "A phone, 390 pixels wide" : "A desktop mail app"}${dark ? ", set to dark" : ""}. ${showAs.kind === "person" ? showAsWords(showAs, shown) : `Merge fields show your own details.${hasConditions ? ` ${showAsWords(showAs, shown)}.` : ""}`}`}
        />
      </div>
    );

  const status = saving ? <SyncState tone="busy" /> : saveError ? <SyncState tone="error" /> : dirty ? <span className="growth-muted">Unsaved changes</span> : <SyncState tone="saved" />;
  const chrome: EditorChromeParts = props.chrome ? props.chrome({ dirty, save }) : {};
  const settingsLabel = selected && selected !== "footer" ? `${BLOCK_LABEL[findBlock(doc, selected)?.block.type ?? "text"]} settings` : selected === "footer" ? "Footer" : "Email settings";

  const head = (
    <EditorHead
      name={details?.name.trim() || "Email"}
      state={chrome.state}
      figures={chrome.figures}
      saved={status}
      actions={
        <>
          <ImportMenu doc={doc} at={insertIndex} onChange={(next) => { change(next); setInsertAt(null); setView("edit"); }} onSelect={(id) => { select(id); requestAnimationFrame(() => focusBlock(canvasRef.current, id)); }} />
          <BeforeItGoes findings={checked.findings} onShow={(id) => { setView("edit"); setSelected(id); requestAnimationFrame(() => focusBlock(canvasRef.current, topOf(doc, id) ?? id)); }} />
          {props.studio ? (
            <StudioEmailDrawer
              {...props.studio}
              look={look}
              onUse={(drafted, chosen) => {
                change({ ...drafted.document, settings: { ...drafted.document.settings, preheader: chosen?.preview || drafted.document.settings.preheader } });
                if (chosen) setDetails((d) => (d ? { ...d, subject: chosen.subject } : d));
                setUsedDraft(drafted.id);
                setView("edit");
                setSelected(null);
              }}
            />
          ) : props.aiReady ? <DraftWithAi draft={props.draft} look={look} voice={props.voice ?? false} onAccept={(drafted, how) => { change(how === "replace" ? { ...drafted, settings: { ...doc.settings, preheader: drafted.settings.preheader || doc.settings.preheader } } : { ...doc, blocks: [...doc.blocks, ...drafted.blocks] }); setView("edit"); setSelected(null); }} /> : null}
          <SendTest
            senders={props.senders}
            mailOn={props.mailOn}
            mailOffWords={props.mailOffWords}
            blocked={fixes.length > 0}
            showAs={hasConditions ? <ShowAsPicker doc={doc} value={showAs} onChange={setShowAs} /> : null}
            showAsWords={hasConditions ? showAsWords(showAs, doc) : null}
            onSend={(senderId) => props.sendTest({ document: doc, senderId, ...(details ? { name: details.name } : {}), ...showAsSend(showAs) })}
          />
          {/* Save fills only while there is something to save. */}
          <Button type="button" variant={(dirty || saveError) && (chrome.saveLeads || !(chrome.actions || chrome.foot)) ? "primary" : "secondary"} size="sm" loading={saving} loadingLabel="Saving…" onClick={() => void save()} aria-keyshortcuts="Control+S Meta+S">
            <Icon name="save" />
            Save
          </Button>
          {chrome.actions}
        </>
      }
    />
  );

  const tools = (
    <div className="growth-email-tools" role="toolbar" aria-label="View">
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
      <Segmented
        label="View"
        size="sm"
        value={view}
        onValueChange={(v) => setView(v as View)}
        options={[
          { value: "edit", label: "Edit", ...(narrow ? {} : { icon: <Icon name="pen-line" /> }) },
          { value: "desktop", label: "Desktop", ...(narrow ? {} : { icon: <Icon name="monitor" /> }) },
          { value: "phone", label: "Phone", ...(narrow ? {} : { icon: <Icon name="smartphone" /> }) },
        ]}
      />
      <ToggleButton
        size="sm"
        pressed={dark}
        onPressedChange={(on) => {
          setDark(on);
          if (on && view === "edit") setView(narrow ? "phone" : "desktop");
        }}
        icon={<Icon name="moon" />}
        label="Dark"
      />
      {hasConditions && view !== "edit" ? <ShowAsPicker compact doc={doc} value={showAs} onChange={setShowAs} /> : null}
    </div>
  );

  return (
    <section className="growth-email-editor" aria-label={details?.name ? `Editing ${details.name}` : "Editing the email"} data-narrow={narrow || undefined}>
      {head}
      {chrome.notice || saveError ? (
        <div className="growth-email-notices">
          {chrome.notice}
          {saveError ? (
            <Alert tone="danger" title="Not saved yet" live="assertive" onDismiss={() => setSaveError(null)}>
              {saveError}
            </Alert>
          ) : null}
        </div>
      ) : null}
      {narrow ? (
        <>
          <div className="growth-email-canvas">
            {tools}
            {canvas}
          </div>
          <div className="growth-email-dock" role="group" aria-label="Panels">
            <Button type="button" onClick={() => setSheet("blocks")} leading={<Icon name="layers" />}>
              Blocks
            </Button>
            <Button type="button" onClick={() => setSheet("settings")} leading={<Icon name="sliders-horizontal" />}>
              {settingsLabel}
            </Button>
          </div>
          <Drawer open={sheet === "blocks"} onClose={() => setSheet(null)} size="sm">
            <DrawerHeader title="Add to the email" />
            <div className="growth-sheet-body">{startPane}</div>
          </Drawer>
          <Drawer open={sheet === "settings"} onClose={() => setSheet(null)} size="sm">
            <DrawerHeader title={settingsLabel} />
            <div className="growth-sheet-body growth-inspector growth-inspector-sheet">{inspector}</div>
          </Drawer>
        </>
      ) : (
        <div className="growth-email-body">
          <aside className="growth-email-left" aria-label="Add">
            {startPane}
          </aside>
          <div className="growth-email-canvas" role="region" aria-label="Email">
            {tools}
            {canvas}
          </div>
          <aside className="growth-inspector growth-email-right" aria-label={settingsLabel}>
            {inspector}
          </aside>
        </div>
      )}
      {chrome.foot}
    </section>
  );
}

function BeforeItGoes({ findings, onShow }: { findings: readonly Finding[]; onShow: (blockId: string) => void }) {
  const fix = findings.filter((f) => f.level === "fix");
  const advice = findings.filter((f) => f.level === "advice");
  const [open, setOpen] = useState(false);
  const row = (f: Finding, i: number) => (
    <li key={`${f.rule}-${i}`} className="growth-finding" data-level={f.level}>
      <Icon name={f.level === "fix" ? "circle-alert" : "info"} />
      <div className="growth-stack-tight">
        {f.where ? <strong>{f.where}</strong> : null}
        <span>{f.sentence}</span>
        {f.blockId ? (
          <Button type="button" size="xs" variant="ghost" onClick={() => { setOpen(false); onShow(f.blockId!); }}>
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
          Before it goes
          {fix.length + advice.length > 0 ? (
            <Count value={fix.length || advice.length} tone={fix.length ? "urgent" : "plain"} aria-label={fix.length ? `${fix.length} to fix` : `${advice.length} worth a look`} />
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Before it goes" side="bottom" align="end" className="growth-findings">
        {findings.length === 0 ? (
          <p className="growth-muted">Nothing to fix and nothing to look at. It is ready to save.</p>
        ) : (
          <div className="growth-stack">
            {fix.length ? (
              <section className="growth-stack-tight">
                <h3 className="growth-findings-head">To fix before it can be saved</h3>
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

function SendTest({
  senders,
  mailOn,
  mailOffWords,
  blocked,
  showAs,
  showAsWords: drawnAs,
  onSend,
}: {
  senders: readonly EditorSender[];
  mailOn: boolean;
  mailOffWords: string;
  blocked: boolean;
  showAs: ReactNode;
  showAsWords: string | null;
  onSend: (senderId?: string) => Promise<ActionState>;
}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sender, setSender] = useState(senders.find((s) => s.isDefault)?.id ?? senders[0]?.id ?? "");
  const send = async () => {
    setSending(true);
    setError(null);
    try {
      const done = await answerOf(onSend(sender || undefined));
      if (done.error) setError(refused(done));
      else {
        toast(done.notice ?? "The test is on its way to you.", { tone: "success" });
        setOpen(false);
      }
    } finally {
      setSending(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => { setOpen(next); setError(null); }}>
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Icon name="mail" />
        Send me a test
      </Button>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>Send me a test</DialogTitle>
        <DialogDescription>The email as it stands, saved or not, to you and nobody else, with the merge fields filled from your own details.</DialogDescription>
        <div className="growth-stack growth-dialog-body">
          {!mailOn ? <Alert tone="warning">{mailOffWords}</Alert> : null}
          {mailOn && senders.length === 0 ? <Alert tone="warning" title="No sender yet">Add a sender on Settings, Sending: a test goes from one.</Alert> : null}
          {blocked ? <Alert tone="warning">Fix what "Before it goes" lists first: a test is refused while a save would be.</Alert> : null}
          {senders.length > 1 ? (
            <Field label="From">
              <Select value={sender} onChange={(event) => setSender(event.target.value)}>
                {senders.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.email})
                  </option>
                ))}
              </Select>
            </Field>
          ) : senders[0] ? (
            <p className="growth-muted">
              From {senders[0].name} ({senders[0].email}).
            </p>
          ) : null}
          {showAs}
          {drawnAs ? <p className="growth-muted">It goes as the preview draws it: {drawnAs}.</p> : null}
          {error ? <Alert tone="danger" live="assertive">{error}</Alert> : null}
        </div>
        <DialogFooter>
          <NextLink className={buttonClass({ variant: "ghost", size: "sm" })} href="/settings/sending">
            Senders
          </NextLink>
          <Button type="button" variant="primary" size="sm" loading={sending} loadingLabel="Sending…" disabled={!mailOn || senders.length === 0 || blocked} onClick={() => void send()}>
            Send the test
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const TONE_OPTIONS = [
  { value: "friendly", label: "Friendly" },
  { value: "plain", label: "Plain" },
  { value: "formal", label: "Formal" },
];

/** Nothing is saved until Save. */
function DraftWithAi({ draft, look, voice, onAccept }: { draft: EmailEditorProps["draft"]; look: EmailEditorProps["look"]; voice: boolean; onAccept: (document: EmailDocument, how: "add" | "replace") => void }) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState("");
  const [tone, setTone] = useState(voice ? "voice" : "friendly");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ document: EmailDocument; notes: string[] } | null>(null);
  const preview = useMemo(() => (result ? renderDocument(result.document, look).html : ""), [result, look]);
  const run = async () => {
    setWorking(true);
    setError(null);
    setResult(null);
    try {
      const done = await answerOf(draft({ notes, tone }));
      if (done.error || !done.document) setError(refused(done, "The draft could not be made just now. Try again in a minute."));
      else setResult({ document: done.document, notes: done.notes ?? [] });
    } finally {
      setWorking(false);
    }
  };
  const accept = (how: "add" | "replace") => {
    if (!result) return;
    onAccept(result.document, how);
    toast(how === "add" ? "The draft is at the end of the email. Undo takes it out." : "The draft replaced the email. Undo brings it back.", { tone: "success" });
    setResult(null);
    setOpen(false);
  };
  return (
    <>
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Icon name="sparkles" />
        Draft with AI
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} size="md">
        <DrawerHeader title="Draft with AI" subtitle={`Paste notes or an outline. You get blocks to add or throw away; nothing is saved until you save.${voice ? " Written in your brand voice." : ""}`} />
        <div className="growth-stack growth-sheet-body">
          <Field label="What the email should say" required hint="Facts the notes do not give come back as [placeholders]. A button keeps a link only when it is in your notes.">
            <Textarea value={notes} rows={8} autoGrow maxRows={16} maxLength={8000} showCount onValueChange={setNotes} />
          </Field>
          <Field label="Tone">
            <Segmented label="Tone" size="sm" value={tone} onValueChange={setTone} options={voice ? [{ value: "voice", label: "Our voice" }, ...TONE_OPTIONS] : TONE_OPTIONS} />
          </Field>
          <div className="growth-actions">
            <Button type="button" variant="primary" loading={working} loadingLabel="Drafting…" disabled={!notes.trim()} onClick={() => void run()}>
              <Icon name="sparkles" />
              {result ? "Draft again" : "Draft"}
            </Button>
          </div>
          {error ? <Alert tone="danger" live="assertive">{error}</Alert> : null}
          {result ? (
            <div className="growth-stack">
              <PracticeAiLine />
              {result.notes.map((n) => (
                <Alert key={n} tone="info">
                  {n}
                </Alert>
              ))}
              <div className="growth-draft-preview">
                <PreviewFrame html={preview} title="The draft as a reader would see it" height={420} />
              </div>
              <div className="growth-actions">
                <Button type="button" variant="primary" onClick={() => accept("add")}>
                  Add to the end
                </Button>
                <Button type="button" onClick={() => accept("replace")}>
                  Replace the email
                </Button>
                <Button type="button" variant="ghost" onClick={() => setResult(null)}>
                  Discard
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </Drawer>
    </>
  );
}
