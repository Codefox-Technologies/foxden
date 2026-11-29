"use client";
/**
 * Suggest mode on a live doc (design §6.7): what it adds to the live page
 * (components/live/LivePage.tsx), which asks for it once per render:
 * - `extensions`: the open suggestions marked in the live doc (./marks.ts), made once with the provider;
 * - `barItem`: "Suggest" in the page's bar, for anyone the space lets suggest (readers included, by the
 *   founder's default), and the suggestions this copy cannot place, listed; while suggesting, the draft's
 *   save line;
 * - `override`: while the person suggests, their draft (a Y.Doc of its own), which the editor shows in place
 *   of the live doc, with `label` in the bar and `onExit` to leave it. Null: the live doc, as always.
 *
 * The live doc is never touched: the draft is saved through the app as markdown
 * (`saveSuggestionAction`), a moment after each pause in typing, and "Saved" only once that has committed.
 * Until then it is kept in the browser (`safeLocal`), so a reload or a dropped connection loses nothing: the
 * next time the person suggests on the page, an unsaved copy of their draft is saved first. A draft
 * reviewed or withdrawn while they typed ends suggest mode, and says so.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Extensions } from "@tiptap/core";
import { holdWhile } from "@/components/editor/hold";
import * as Y from "yjs";
import { saveSuggestionAction, startSuggestingAction } from "@/app/(app)/p/[id]/proposals/actions";
import type { EditorOverride } from "@/components/live/LivePage";
import type { CollabProvider } from "@/lib/collab/client";
import { applyMarkdownToYDoc, yDocToMarkdown } from "@/lib/doc/codec";
import { Icon } from "@/packages/brand/react/icons";
import { Popover, PopoverContent, PopoverTrigger, Tooltip } from "@/packages/brand/react/Popover";
import { safeLocal } from "@/packages/brand/react/storage";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { proposalMarks, reviewHref, type Unplaced } from "./marks";
import styles from "./proposals.module.css";

export interface SuggestModeInput {
  pageId: string;
  /** Null until the page's provider is made. */
  provider: CollabProvider | null;
  canEdit: boolean;
  canSuggest: boolean;
}

export interface SuggestMode {
  extensions: Extensions;
  barItem: ReactNode;
  override: EditorOverride | null;
}

/** How long typing pauses before the draft is saved. */
const SAVE_AFTER_MS = 600;

type SaveState = "saved" | "saving" | "failed";

interface Draft {
  ydoc: Y.Doc;
  baseVersion: number;
}

/** What the browser keeps of a draft until the app has it. */
interface Kept {
  proposalId: string | null;
  baseVersion: number;
  markdown: string;
}

const keptKey = (pageId: string) => `library.suggest.${pageId}`;

function readKept(pageId: string): Kept | null {
  try {
    const raw = safeLocal.get(keptKey(pageId));
    const kept = raw ? (JSON.parse(raw) as Kept) : null;
    return kept && typeof kept.markdown === "string" && typeof kept.baseVersion === "number" ? kept : null;
  } catch {
    return null;
  }
}

export const SAVE_WORDS: Record<SaveState, string> = { saved: "Saved as a suggestion", saving: "Saving…", failed: "Not saved" };

/**
 * Suggest holds the live editor still while it starts (components/editor/hold.ts). The mode only flips after a server
 * round trip (`startSuggestingAction`), and until the draft exists a keystroke would be written into the live page as a
 * new version with no suggestion.
 */
const holdWhileStarting = (starting: { current: boolean }) => holdWhile("librarySuggestHold", () => starting.current);

export function useSuggestMode({ pageId, provider, canSuggest }: SuggestModeInput): SuggestMode {
  const [unplaced, setUnplaced] = useState<Unplaced[]>([]);
  // True from the press of Suggest until the draft is shown (or starting failed): the live editor takes no edit.
  const holding = useRef(false);
  const extensions = useMemo(() => (provider ? [holdWhileStarting(holding), proposalMarks(provider, { pageId, onUnplaced: setUnplaced })] : []), [provider, pageId]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [starting, setStarting] = useState(false);
  const proposalId = useRef<string | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const leave = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setDraft(null);
  }, []);

  /** Saves the draft as it reads now; a save asked for while one runs follows it, once. */
  const save = useCallback(
    (d: Draft): Promise<void> => {
      if (inFlight.current) {
        again.current = true;
        return inFlight.current;
      }
      const run = async () => {
        do {
          again.current = false;
          const markdown = yDocToMarkdown(d.ydoc);
          let r;
          try {
            r = await saveSuggestionAction(pageId, { proposalId: proposalId.current, baseVersion: d.baseVersion, markdown });
          } catch (error) {
            // Still kept in this browser (keptKey): the next change, or reopening Suggest, saves it.
            setSaveState("failed");
            toastError("Could not save your suggestion", error);
            return;
          }
          if (r.closed) {
            safeLocal.remove(keptKey(pageId));
            toast(r.error ?? "This suggestion is no longer open.", { tone: "info" });
            proposalId.current = null;
            leave();
            return;
          }
          if (!r.ok) {
            setSaveState("failed");
            toast(r.error ?? "Could not save your suggestion.", { tone: "danger" });
            return;
          }
          proposalId.current = r.proposalId ?? proposalId.current;
          if (!again.current) {
            setSaveState("saved");
            safeLocal.remove(keptKey(pageId));
          }
        } while (again.current);
      };
      inFlight.current = run().finally(() => {
        inFlight.current = null;
      });
      return inFlight.current;
    },
    [pageId, leave],
  );

  // Each change: kept in the browser at once, saved through the app when typing pauses.
  useEffect(() => {
    if (!draft) return;
    const changed = () => {
      setSaveState("saving");
      safeLocal.set(keptKey(pageId), JSON.stringify({ proposalId: proposalId.current, baseVersion: draft.baseVersion, markdown: yDocToMarkdown(draft.ydoc) } satisfies Kept));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        void save(draft);
      }, SAVE_AFTER_MS);
    };
    draft.ydoc.on("update", changed);
    return () => draft.ydoc.off("update", changed);
  }, [draft, pageId, save]);

  // The live editor is released only once the draft's editor has replaced it (or starting failed).
  useEffect(() => {
    if (draft) holding.current = false;
  }, [draft]);

  const enter = async () => {
    if (holding.current) return;
    holding.current = true;
    setStarting(true);
    let r;
    try {
      r = await startSuggestingAction(pageId);
    } catch (error) {
      holding.current = false;
      setStarting(false);
      return void toastError("Could not start suggesting", error);
    }
    if (!r.ok || r.markdown === undefined || r.baseVersion === undefined) {
      holding.current = false;
      setStarting(false);
      return void toast(r.error ?? "Could not start suggesting.", { tone: "danger" });
    }
    const ydoc = new Y.Doc();
    applyMarkdownToYDoc(ydoc, r.markdown);
    proposalId.current = r.proposalId ?? null;
    const d = { ydoc, baseVersion: r.baseVersion };
    // A copy the app never had (a reload, a lost connection): it is this draft's newest text.
    const kept = readKept(pageId);
    if (kept && kept.baseVersion === d.baseVersion && kept.proposalId === proposalId.current && kept.markdown !== r.markdown) {
      applyMarkdownToYDoc(ydoc, kept.markdown);
      setSaveState("saving");
      void save(d);
    } else {
      if (kept) safeLocal.remove(keptKey(pageId));
      setSaveState("saved");
    }
    setDraft(d);
    setStarting(false);
  };

  const exit = useCallback(async () => {
    if (!draft) return;
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
      await save(draft);
    } else if (inFlight.current) await inFlight.current;
    leave();
  }, [draft, save, leave]);

  const override = useMemo<EditorOverride | null>(() => (draft ? { ydoc: draft.ydoc, label: "Suggesting", onExit: () => void exit() } : null), [draft, exit]);

  let barItem: ReactNode = null;
  if (draft) {
    barItem = (
      <span className={styles.saving} role="status" data-suggest-status={saveState}>
        {saveState === "saved" && !proposalId.current ? "Type to suggest a change" : SAVE_WORDS[saveState]}
      </span>
    );
  } else if (provider && canSuggest) {
    barItem = (
      <>
        {unplaced.length > 0 && <UnplacedList pageId={pageId} unplaced={unplaced} />}
        <Tooltip content="Write your changes as a suggestion. The page stays as it is until someone accepts them.">
          <button type="button" className="fx-editor-tool" aria-label={starting ? "Starting to suggest" : "Suggest"} aria-busy={starting} disabled={starting} onClick={() => void enter()}>
            <Icon name="pen-line" />
            <span className="lib-wide-label">{starting ? "Starting…" : "Suggest"}</span>
          </button>
        </Tooltip>
      </>
    );
  } else if (unplaced.length > 0) {
    barItem = <UnplacedList pageId={pageId} unplaced={unplaced} />;
  }
  return { extensions, barItem, override };
}

/** Suggestions whose passage this copy of the page no longer holds as they were made: listed, each with its review. */
function UnplacedList({ pageId, unplaced }: { pageId: string; unplaced: Unplaced[] }) {
  const byProposal = [...new Map(unplaced.map((u) => [u.proposalId, u])).values()];
  return (
    <Popover>
      <PopoverTrigger className="fx-btn fx-btn-ghost fx-btn-sm">
        {unplaced.length === 1 ? "1 suggestion elsewhere" : `${unplaced.length} suggestions elsewhere`}
      </PopoverTrigger>
      <PopoverContent aria-label="Suggestions not shown in the page" side="bottom" align="end" sideOffset={8}>
        <div className={styles.unplacedPanel}>
          <p className="fx-hint">The passages these change have changed since, so they are not marked in the page.</p>
          <ul className={styles.unplaced}>
            {byProposal.map((u) => (
              <li key={u.proposalId}>
                <Link href={reviewHref(pageId, u.proposalId)}>Review {u.proposer}&apos;s suggestion</Link>
              </li>
            ))}
          </ul>
        </div>
      </PopoverContent>
    </Popover>
  );
}
