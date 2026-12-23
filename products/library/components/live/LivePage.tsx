"use client";
/**
 * A doc page, live: the page editor on a `CollabProvider`.
 * - A token is asked for before every (re)connection; it lives two minutes.
 * - Read only, the token sends nothing, but every change still arrives live.
 * - While a clash is open, saving a version is paused. One this copy cannot place is listed under the
 * banner.
 * - Access gone (`no-access`): nothing reconnects and the editor takes no typing. Coming back to the tab
 * asks once whether access has returned.
 * - A purge moved the page's epoch (`reset`): the page starts again with a fresh provider and doc, and
 * says so when unsent edits could not be kept.
 * - Comments and suggest mode each add what they draw through one hook (`useLiveComments`,
 * `useSuggestMode`).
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
import { PageStarter } from "@/components/pages/PageStarter";
import { DetailsToggle } from "@/components/pages/ReadLayout";
import styles from "./LivePage.module.css";

export interface LivePageProps {
  pageId: string;
  user: { name: string; id?: string };
  canEdit: boolean;
  space: { name: string; href: string };
  /** `COLLAB_URL`, when the collab service is not `/collab` on this origin. */
  collabUrl?: string;
  /** The space's setting lets this person comment (lib/spaces/collaboration.ts); false when not given. */
  canComment?: boolean;
  /** The space's setting lets this person suggest changes; false when not given. */
  canSuggest?: boolean;
  starter?: boolean;
  saved?: ReactNode;
  /** Why this person cannot change the page, said on its "Read only" (a page in the trash); a reader's reason when left out. */
  readOnlyWhy?: string;
  title?: string;
  closed?: readonly string[];
}

/** The person's draft, shown in the editor in place of the live doc. */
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
        key={`${props.pageId}:${props.user.id}:${generation}`}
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

function LiveEditor({ pageId, user, canEdit: mayEdit, space, collabUrl, canComment, canSuggest, starter, saved, readOnlyWhy, title, closed, onReset }: LivePageProps & { onReset: (lostEdits: boolean) => void }) {
  const provider = useCollabProvider({ pageId, url: collabUrl, token: () => fetchToken(pageId) });
  const snapshot = useCollabStatus(provider);
  const { status, clashes } = snapshot;
  const noAccess = status === "no-access";
  const canEdit = mayEdit && !noAccess;
  // Until the live page has arrived once, the saved text stands in for it, so a page can be read with the
  // collab service down. It is never edited.
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    if (status === "saved" || status === "saving" || status === "updating") setArrived(true);
  }, [status]);
  // The editor is held until the live page arrives: the browser's empty page and the live one each hold
  // their own first paragraph, so text typed before then lands beside blank lines.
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
        closed={closed}
        bodyHidden={standIn}
        title={override ? undefined : title}
        starter={starter && arrived && !override ? (apply) => <PageStarter pageId={pageId} apply={apply} /> : undefined}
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

function Presence({ awareness }: { awareness: Awareness }) {
  const [people, setPeople] = useState<{ name: string; hue?: PersonHue }[]>([]);
  useEffect(() => {
    const read = () => {
      const byName = new Map<string, string | undefined>();
      for (const state of awareness.getStates().values()) {
        const user = state.user as { name?: unknown; id?: unknown } | undefined;
        if (typeof user?.name === "string" && user.name) byName.set(user.name, typeof user.id === "string" ? user.id : byName.get(user.name));
      }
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
