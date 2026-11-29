"use client";
/**
 * A doc page, live (design §6.2 to §6.6): the page editor on a `CollabProvider`, who else is here,
 * the Saving / Saved / Offline / Updating line, "Save a version" with a note, and the page's clashes
 * shown both ways inline.
 *
 * - The provider asks `/api/collab/token` for a token before every (re)connection (they live two
 *   minutes), and reaches the collab service at `collabUrl`, or `/collab` on this origin.
 * - Read only (`canEdit` false: a reader, or a trashed page), the editor takes no typing and its
 *   token sends nothing, but every change still arrives live.
 * - A clash's live side is marked in the doc (`clash-marks.ts`) and its card follows it: the
 *   incoming side, and keep mine, take incoming or edit, through `resolveClashAction`. A clash this
 *   copy cannot place (its blocks were deleted) is listed under the banner instead. While any is
 *   open, saving a version is paused, and the banner says so.
 * - Access gone (`no-access`: the token route refused, or the collab service refused the person as
 *   they joined): nothing reconnects, the editor takes no typing, and the page says so with the way
 *   back to its space and home. Coming back to the tab asks once whether access has returned.
 * - A purge moved the page's epoch (`reset`): the page starts again with a fresh provider and doc,
 *   and says so when unsent edits could not be kept (`LOST_EDITS_WORDS`).
 * - An image dropped or pasted goes to `/api/pages/<id>/images`, which answers the URL the page's
 *   readers fetch it from; `[[` offers the pages `/api/pages/search` finds from this page's space,
 *   and a click on a `[[link]]` follows it through `/p/<id>/link` (`lib/links/href.ts`); `@` offers the people
 *   who can read the page (`mentionPeopleAction`, as a comment's picker does).
 * - Comments and suggest mode (phase 3) each add what they draw through one hook
 *   (`useLiveComments`, `useSuggestMode`): marks in the doc, "Comment" on a selection and its shortcut,
 *   the threads' panel after the editor, "Suggest" in the bar, and while someone suggests, their draft
 *   (`EditorOverride`) in the editor in place of the live doc. Each draws nothing until it is built.
 */
import Link from "next/link";
import { useEffect, useMemo, useReducer, useRef, useState, useTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";
import { resolveClashAction } from "@/app/(app)/actions";
import { mentionPeopleAction } from "@/app/(app)/p/[id]/comments/actions";
import { useLiveComments } from "@/components/comments/LiveComments";
import { holdWhile } from "@/components/editor/hold";
import { PageEditor, type PageOption } from "@/components/editor/PageEditor";
import { useSuggestMode } from "@/components/proposals/SuggestMode";
import { PageBody } from "@/components/pages/PageBody";
import { suiteSourceFor } from "@/components/suite/SuiteLink";
import { COLLAB_WORDS, CollabNoAccess, LOST_EDITS_WORDS } from "@/lib/collab/client";
import type { LiveClash } from "@/lib/collab/protocol";
import { useCollabProvider, useCollabStatus } from "@/lib/collab/react";
import { pageLinkHref } from "@/lib/links/href";
import { AvatarStack } from "@/packages/brand/react/Avatar";
import { hueFor, type PersonHue } from "@/packages/brand/react/person-hues";
import { Field, Textarea } from "@/packages/brand/react/controls";
import { Tooltip } from "@/packages/brand/react/Popover";
import { toastError } from "@/packages/brand/react/Toaster";
import { clashMarks, locateClash } from "./clash-marks";
import { SaveVersion } from "./SaveVersion";
import { setTypedSave } from "./typed";
import { PageStarter, type StarterTemplate } from "@/components/pages/PageStarter";
import { DetailsToggle } from "@/components/pages/ReadLayout";
import styles from "./LivePage.module.css";

export interface LivePageProps {
  pageId: string;
  /** This person as the others see them (their id gives their one stored hue). */
  user: { name: string; id?: string };
  canEdit: boolean;
  /** The page's space, where the page sends someone who no longer has access to it. */
  space: { name: string; href: string };
  /** `COLLAB_URL`, when the collab service is not `/collab` on this origin. */
  collabUrl?: string;
  /** The space's setting lets this person comment (lib/spaces/collaboration.ts); false when not given. */
  canComment?: boolean;
  /** The space's setting lets this person suggest changes; false when not given. */
  canSuggest?: boolean;
  /** What an empty page offers its editors to begin from (components/pages/PageStarter.tsx). */
  starter?: { templates: StarterTemplate[]; ai: boolean };
  /** The saved text, drawn by the server: what a reader sees until the live page arrives, and while it cannot. */
  saved?: ReactNode;
  /** Why this person cannot change the page, said on its "Read only" (a page in the trash); a reader's reason when left out. */
  readOnlyWhy?: string;
  /** The page's title, drawn above it: a reader is not shown a first heading that says it again. */
  title?: string;
}

/**
 * What suggest mode hands the editor in place of the live doc (components/proposals/SuggestMode.tsx): the
 * person's draft, what the bar calls it while it is shown, and how to leave it.
 */
export interface EditorOverride {
  ydoc: Y.Doc;
  label: string;
  onExit: () => void;
}

export function LivePage(props: LivePageProps) {
  const [generation, setGeneration] = useState(0);
  const [lost, setLost] = useState(false);
  return (
    <>
      {lost && (
        <div className="lib-banner" role="alert">
          <span>{LOST_EDITS_WORDS}</span>
          <button type="button" className="fx-btn fx-btn-sm" onClick={() => setLost(false)}>Dismiss</button>
        </div>
      )}
      <LiveEditor
        key={generation}
        {...props}
        onReset={(lostEdits) => {
          if (lostEdits) setLost(true);
          setGeneration((g) => g + 1);
        }}
      />
    </>
  );
}

/** A token, or `CollabNoAccess` when the app refuses one (signed out, switched off, or the page is gone for this person). */
async function fetchToken(pageId: string): Promise<string> {
  const res = await fetch(`/api/collab/token?page=${encodeURIComponent(pageId)}`, { cache: "no-store" });
  if (res.status === 401 || res.status === 403 || res.status === 404) throw new CollabNoAccess(`collab token: ${res.status}`);
  if (!res.ok) throw new Error(`collab token: ${res.status}`);
  return ((await res.json()) as { token: string }).token;
}

/** Stores an image for this page and answers where its readers fetch it (lib/files/upload.ts `uploadDocImage`). */
async function uploadImage(pageId: string, file: File): Promise<string> {
  // The one toast for a failed image: the editor only stops inserting it.
  let res: Response;
  try {
    res = await fetch(`/api/pages/${encodeURIComponent(pageId)}/images`, { method: "POST", body: file, headers: { "content-type": file.type || "application/octet-stream" } });
  } catch (error) {
    toastError("The image could not be added", error);
    throw error;
  }
  const body = (await res.json().catch(() => ({}))) as { url?: string; message?: string };
  if (!res.ok || !body.url) {
    toastError("The image could not be added", Object.assign(new Error(body.message ?? ""), { status: res.status }));
    throw new Error(`image upload: ${res.status}`);
  }
  return body.url;
}

/** What `[[` offers: readable pages by title, each as it is written from this page. */
async function findPages(pageId: string, query: string): Promise<PageOption[]> {
  try {
    const res = await fetch(`/api/pages/search?q=${encodeURIComponent(query)}&from=${encodeURIComponent(pageId)}`);
    if (!res.ok) throw Object.assign(new Error(""), { status: res.status });
    return ((await res.json()) as { pages: PageOption[] }).pages;
  } catch (error) {
    // Asked on each key typed after `[[`: one toast, rewritten in place, not one per key.
    toastError("Could not look for pages to link", error, { id: "lib-link-search" });
    return [];
  }
}

function LiveEditor({ pageId, user, canEdit: mayEdit, space, collabUrl, canComment, canSuggest, starter, saved, readOnlyWhy, title, onReset }: LivePageProps & { onReset: (lostEdits: boolean) => void }) {
  const provider = useCollabProvider({ pageId, url: collabUrl, token: () => fetchToken(pageId) });
  const snapshot = useCollabStatus(provider);
  const { status, clashes } = snapshot;
  const noAccess = status === "no-access";
  const canEdit = mayEdit && !noAccess;
  // Until the live page has arrived once, the saved text stands in for it (owner: with the collab
  // service down a page drew an empty box, so nobody could even read it). It is never edited: the editor takes
  // over the moment the page arrives.
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    if (status === "saved" || status === "saving" || status === "updating") setArrived(true);
  }, [status]);
  // Nor is the empty editor typed into before then (Library's soft-launch checks): the browser's empty page and the
  // live one each hold their own first paragraph, so what was typed in that moment landed beside blank lines once the
  // page arrived. The editor is held until then (components/editor/hold.ts), and the caret a new page asks for lands
  // the moment it is let go (PageControls' useArrival waits for an editable editor).
  const waiting = useRef(true);
  waiting.current = !arrived;
  const releases = useRef(new Set<() => void>());
  useEffect(() => {
    if (arrived) for (const release of releases.current) release();
  }, [arrived]);
  const hold = useMemo(
    () =>
      holdWhile("libraryLiveArrival", () => waiting.current, (release) => {
        releases.current.add(release);
        return () => releases.current.delete(release);
      }),
    [],
  );
  const slots = useRef(new Map<string, HTMLElement>());
  const slot = (id: string) => {
    let el = slots.current.get(id);
    if (!el) {
      el = document.createElement("div");
      el.contentEditable = "false";
      el.className = styles.slot!;
      slots.current.set(id, el);
    }
    return el;
  };
  const extensions = useMemo(
    () => (provider ? [hold, clashMarks(provider.doc, { clashes: () => provider.snapshot.clashes, subscribe: (fn) => provider.subscribe(fn), slot })] : []),
    [provider], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const placed = usePlaced(provider?.doc ?? null, clashes);
  const comments = useLiveComments({ pageId, provider, canEdit, canComment: !!canComment && !noAccess });
  const suggest = useSuggestMode({ pageId, provider, canEdit, canSuggest: !!canSuggest && !noAccess });
  const override = suggest.override;
  const pageExtensions = useMemo(() => [...extensions, ...comments.extensions, ...suggest.extensions], [extensions, comments.extensions, suggest.extensions]);
  // A draft is left when the page it was cut from resets or is no longer this person's.
  useEffect(() => {
    if (override && (status === "reset" || noAccess)) override.onExit();
  }, [override, status, noAccess]);

  useEffect(() => {
    if (status === "reset") onReset(snapshot.lostEdits);
  }, [status]); // eslint-disable-line react-hooks/exhaustive-deps
  // The page's head asks for what is typed as a version before it duplicates or downloads the page (./typed.ts).
  useEffect(() => (provider && canEdit ? setTypedSave(() => provider.save()) : undefined), [provider, canEdit]);
  // No access: asked again only when the person comes back to the tab, never on a timer.
  useEffect(() => {
    if (!provider || !noAccess) return;
    const back = () => document.visibilityState === "visible" && void provider.resume();
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [provider, noAccess]);
  useEffect(() => {
    for (const id of slots.current.keys()) if (!clashes.some((c) => c.id === id)) slots.current.delete(id);
  }, [clashes]);

  if (!provider) return <div className={styles.live} aria-busy="true" />;
  const unplaced = clashes.filter((c) => !placed.has(c.id));
  const card = (clash: LiveClash, i: number) => (
    <ClashCard key={clash.id} clash={clash} n={i + 1} of={clashes.length} canEdit={canEdit} placed={placed.has(clash.id)} />
  );

  const standIn = !arrived && !!saved && !override && (status === "connecting" || status === "offline");
  return (
    <div className={styles.live}>
      <PageEditor
        // The editor reads `editable` as it mounts: a page that lost access is drawn again, read only, and a
        // draft (suggest mode) is an editor of its own.
        key={override ? "override" : noAccess ? "no-access" : "live"}
        ydoc={override?.ydoc ?? provider.doc}
        awareness={override ? undefined : provider.awareness}
        user={user}
        editable={override ? true : canEdit}
        extensions={override ? [] : pageExtensions}
        onUploadImage={canEdit ? (file) => uploadImage(pageId, file) : undefined}
        searchPages={(query) => findPages(pageId, query)}
        linkHref={(target) => pageLinkHref(pageId, target)}
        mentionPeople={() =>
          mentionPeopleAction(pageId).then(
            (r) => r.people,
            (error) => {
              // The editor asks again on the next key: one toast, rewritten in place.
              toastError("Could not list who to mention", error, { id: "lib-mention-people" });
              throw error;
            },
          )
        }
        suite={suiteSourceFor(pageId)}
        bodyHidden={standIn}
        title={override ? undefined : title}
        starter={starter && !override ? (apply) => <PageStarter pageId={pageId} templates={starter.templates} ai={starter.ai} apply={apply} /> : undefined}
        selectionActions={override ? undefined : comments.selectionActions}
        keys={override ? undefined : comments.keys}
        barStart={
          override ? (
            <span className={styles.status}>{override.label}</span>
          ) : (
            <>
              <span className={styles.status} data-status={status}>{status === "reset" || noAccess ? "" : COLLAB_WORDS[status]}</span>
              {!canEdit && (
                <Tooltip content={noAccess ? "You can no longer open this page." : (readOnlyWhy ?? "You can read this page. The people who can edit its space can change it.")}>
                  <span className={styles.readOnly} tabIndex={0}>Read only</span>
                </Tooltip>
              )}
            </>
          )
        }
        barLast={<DetailsToggle />}
        barEnd={
          <>
            <Presence awareness={provider.awareness} />
            {comments.barItem}
            {suggest.barItem}
            {canEdit && !override && <SaveVersion provider={provider} paused={clashes.length > 0} />}
            {override && (
              <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" onClick={override.onExit}>
                Done
              </button>
            )}
          </>
        }
      >
        {standIn && (
          <div className={styles.standIn}>
            {status === "offline" && <p className="lib-note" role="status">Live editing cannot be reached just now. This is the page as last saved; it becomes editable again by itself.</p>}
            {saved}
          </div>
        )}
        {noAccess && (
          <div className="lib-banner" role="alert">
            <span>
              {COLLAB_WORDS["no-access"]}.{snapshot.unsaved ? " Your latest changes here were not saved." : ""}
            </span>
            <span className="lib-row">
              <Link href={space.href} className="fx-btn fx-btn-sm">Back to {space.name}</Link>
              <Link href="/" className="fx-btn fx-btn-sm fx-btn-ghost">Home</Link>
            </span>
          </div>
        )}
        {clashes.length > 0 && (
          <div className="lib-banner" role="status">
            <span>
              {clashes.length === 1 ? "One passage clashes" : `${clashes.length} passages clash`} between edits made here and a write from
              outside. Each is shown both ways below. Saving a version is paused until they are resolved
              {canEdit ? "." : ", by someone who can edit this page."}
            </span>
          </div>
        )}
        {unplaced.length > 0 && <div className={styles.unplaced}>{unplaced.map((c) => card(c, clashes.indexOf(c)))}</div>}
      </PageEditor>
      {comments.panel}
      {clashes.filter((c) => placed.has(c.id)).map((c) => createPortal(card(c, clashes.indexOf(c)), slot(c.id), c.id))}
    </div>
  );
}

/** Which clashes this copy of the doc can place, recomputed as the doc changes (only while there are any). */
function usePlaced(doc: Y.Doc | null, clashes: readonly LiveClash[]): Set<string> {
  const [, changed] = useReducer((n: number) => n + 1, 0);
  const any = clashes.length > 0;
  useEffect(() => {
    if (!doc || !any) return;
    doc.on("update", changed);
    return () => doc.off("update", changed);
  }, [doc, any]);
  return new Set(doc ? clashes.filter((c) => locateClash(doc, c)).map((c) => c.id) : []);
}

/** Everyone with the page open, by the name their editor publishes, each once. */
function Presence({ awareness }: { awareness: Awareness }) {
  const [people, setPeople] = useState<{ name: string; hue?: PersonHue }[]>([]);
  useEffect(() => {
    const read = () => {
      const byName = new Map<string, string | undefined>();
      for (const state of awareness.getStates().values()) {
        const user = state.user as { name?: unknown; id?: unknown } | undefined;
        if (typeof user?.name === "string" && user.name) byName.set(user.name, typeof user.id === "string" ? user.id : byName.get(user.name));
      }
      // Each person in their one stored hue, as on every other screen (den canon v9, 7.9).
      setPeople([...byName].sort(([a], [b]) => a.localeCompare(b)).map(([name, id]) => ({ name, hue: id ? hueFor(id) : undefined })));
    };
    read();
    awareness.on("change", read);
    return () => awareness.off("change", read);
  }, [awareness]);
  if (people.length === 0) return null;
  return (
    <span className={styles.presence} data-presence>
      <span className="fx-sr-only">Here now:</span>
      <AvatarStack people={people} size="xs" />
    </span>
  );
}

/** One clash: the incoming side beside the live one, and (to an editor) the three ways to resolve it. */
function ClashCard({ clash, n, of, canEdit, placed }: { clash: LiveClash; n: number; of: number; canEdit: boolean; placed: boolean }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const resolve = (choice: "live" | "incoming" | { markdown: string }) =>
    start(async () => {
      try {
        const result = await resolveClashAction(clash.id, choice);
        if (result.error) toastError("The clash was not resolved", new Error(result.error));
      } catch (error) {
        toastError("The clash was not resolved", error);
      }
    });
  return (
    <section className={styles.clash} aria-label={`Clash ${n} of ${of}`}>
      {placed ? (
        <p className={styles.side}>Live: the marked passage above, as the page has it now.</p>
      ) : (
        <>
          <p className={styles.side}>Live, as it was when the write arrived (its blocks are no longer in the page):</p>
          <PageBody markdown={clash.live} empty="Nothing." />
        </>
      )}
      <p className={styles.side}>Incoming, from version {clash.incomingVersion}:</p>
      <div className={styles.incoming}>
        <PageBody markdown={clash.incoming} empty="Nothing: the write removes this passage." />
      </div>
      {!canEdit ? (
        <p className={styles.side}>Someone who can edit this page resolves it.</p>
      ) : editing === null ? (
        <div className="lib-row">
          <button type="button" className="fx-btn fx-btn-sm" disabled={pending} onClick={() => resolve("live")}>Keep mine</button>
          <button type="button" className="fx-btn fx-btn-sm" disabled={pending} onClick={() => resolve("incoming")}>Take incoming</button>
          <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" disabled={pending} onClick={() => setEditing(clash.live)}>Edit</button>
        </div>
      ) : (
        <form
          className="lib-stack"
          onSubmit={(e) => {
            e.preventDefault();
            resolve({ markdown: editing });
          }}
        >
          <Field label="The passage as it should read (markdown)">
            <Textarea value={editing} onChange={(e) => setEditing(e.target.value)} rows={Math.min(12, editing.split("\n").length + 1)} />
          </Field>
          <div className="lib-row">
            <button type="submit" className="fx-btn fx-btn-sm fx-btn-primary" disabled={pending}>Use this text</button>
            <button type="button" className="fx-btn fx-btn-sm fx-btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
