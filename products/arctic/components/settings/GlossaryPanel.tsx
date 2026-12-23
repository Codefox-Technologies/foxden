"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { Button, Chip } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { SettingsGroup } from "@brand/react/Frame";
import { SearchInput } from "@brand/react/inputs";
import { List, ListGroup, ListItem } from "@brand/react/List";
import { LocalTime } from "@brand/react/LocalTime";
import { Alert } from "@brand/react/Notice";
import { RowActions, type RowAction } from "@brand/react/RowActions";
import { SkeletonRows } from "@brand/react/Skeleton";
import { toast, toastError } from "@brand/react/Toaster";
import { invalidateGlossary } from "@/components/useGlossaryFix";
import { GlossaryAllDialog, type AllReview } from "./GlossaryAllDialog";
import { GlossaryTermDialog, type TermDialogMode, type TermDraft } from "./GlossaryTermDialog";
import { findTerms, saidLine } from "@/lib/glossary-list";
import { glossaryWithSuggestion } from "@/lib/glossary-learn";
import { openLiveStream } from "@/lib/live-stream";
import { usePlayground } from "@/components/Providers";
import { PLAYGROUND_OFF } from "@/lib/playground-copy";

/**
 * Suggestions from the meeting scan (lib/glossary-scan.ts) wait for an admin: nothing is added on its own. The
 * server decides `canEdit`; the read-only state here is not the check.
 */

interface Stats {
  meetings: number;
  hits: number;
  lastSeenAt: string | null;
}

interface Entry {
  term: string;
  soundsLike: string[];
  note: string | null;
  stats: Stats;
}

interface Suggestion extends Entry {
  id: string;
  kind: "new" | "variants";
  category: string | null;
}

interface Glossary {
  entries: Entry[];
  suggestions: Suggestion[];
  canEdit: boolean;
  ai: { on: boolean; words: string | null };
  learning: number;
  limits: { entriesMax: number; termMax: number; variantsMax: number; noteMax: number };
}

const CATEGORY: Record<string, string> = {
  person: "Person",
  company: "Company",
  product: "Product",
  acronym: "Acronym",
  jargon: "Jargon",
  other: "Term",
};

const plain = ({ term, soundsLike, note }: { term: string; soundsLike: string[]; note: string | null }) => ({
  term,
  soundsLike,
  note,
});

const EMPTY_DRAFT: TermDraft = { term: "", soundsLike: [], note: "" };

export function GlossaryPanel() {
  const playground = Boolean(usePlayground());
  const [data, setData] = useState<Glossary | null>(null);
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<{ mode: TermDialogMode; initial: TermDraft; suggestion?: Suggestion } | null>(null);
  const [all, setAll] = useState<AllReview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/settings/glossary", { cache: "no-store" }).catch(() => null);
    if (r?.ok) setData((await r.json()) as Glossary);
  }, []);

  useEffect(() => {
    void load();
    return openLiveStream({
      url: "/api/events",
      onOpen: () => void load(),
      onMessage: (e) => {
        try {
          if ((JSON.parse(e.data) as { topic?: string }).topic === "glossary") void load();
        } catch {
          /* not ours */
        }
      },
    });
  }, [load]);

  const terms = useMemo(() => (data ? findTerms(data.entries, query) : []), [data, query]);
  const queue = useMemo(() => (data ? findTerms(data.suggestions, query) : []), [data, query]);

  if (!data) {
    return (
      <SettingsGroup title="Glossary" className="mb-8 last:mb-0">
        <SkeletonRows rows={4} />
      </SettingsGroup>
    );
  }
  const { canEdit, limits, ai } = data;
  const entries = data.entries.map(plain);

  const saveList = async (next: ReturnType<typeof plain>[], done: string): Promise<boolean> => {
    const res = await fetch("/api/settings/glossary", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entries: next }),
    }).catch(() => null);
    const body = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) {
      setError(body.error || "Could not reach the server.");
      toastError("Could not save the glossary", body.error || "Could not reach the server.");
      return false;
    }
    setData(body as Glossary);
    invalidateGlossary();
    toast(done, { tone: "success" });
    return true;
  };

  const review = async (s: Suggestion, action: "accept" | "dismiss", edits?: TermDraft) => {
    const res = await fetch(`/api/settings/glossary/suggestions/${encodeURIComponent(s.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action,
        ...(edits ? { term: edits.term, soundsLike: edits.soundsLike, note: edits.note || null } : {}),
      }),
    }).catch(() => null);
    const body = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok) return { error: (body.error as string) || "Could not reach the server." };
    if (action === "accept") invalidateGlossary();
    await load();
    toast(action === "accept" ? `Added ${s.term}.` : `Dismissed ${s.term}.`, { tone: action === "accept" ? "success" : undefined });
    return null;
  };

  const reviewAll = async (forms: boolean) => {
    if (!all) return;
    setBusy(true);
    const res = await fetch("/api/settings/glossary/suggestions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: all.action, ids: all.suggestions.map((s) => s.id), forms }),
    }).catch(() => null);
    const body = res ? await res.json().catch(() => ({})) : {};
    setBusy(false);
    setAll(null);
    if (!res?.ok) return toastError("Could not review the suggestions", body.error || "Could not reach the server.");
    if (all.action === "accept") invalidateGlossary();
    await load();
    const { decided, left } = body as { decided: number; left: number };
    toast(`${all.action === "accept" ? "Added" : "Dismissed"} ${decided} ${decided === 1 ? "suggestion" : "suggestions"}.${left ? ` ${left} still to look at.` : ""}`, { tone: all.action === "accept" ? "success" : undefined });
  };

  const quickAccept = async (s: Suggestion) => {
    // Checked first, so a clash opens the dialog rather than a toast.
    const err = await review(s, "accept");
    if (err) {
      setError(err.error);
      toastError(`Could not add ${s.term}`, err.error);
      openAccept(s);
    }
  };

  const openAccept = (s: Suggestion) =>
    setDialog({
      mode: { kind: "accept", ...(s.kind === "variants" ? { variantsOf: s.term } : {}) },
      initial: { term: s.term, soundsLike: s.soundsLike, note: s.note ?? "" },
      suggestion: s,
    });

  const submitDialog = async (draft: TermDraft) => {
    if (!dialog) return;
    setBusy(true);
    setError(null);
    try {
      const { mode } = dialog;
      let ok = false;
      if (mode.kind === "accept" && dialog.suggestion) {
        const err = await review(dialog.suggestion, "accept", draft);
        if (err) {
          setError(err.error);
          toastError(`Could not add ${dialog.suggestion.term}`, err.error);
        }
        ok = !err;
      } else if (mode.kind === "edit") {
        const next = entries.map((e) =>
          e.term === mode.original ? { term: draft.term, soundsLike: draft.soundsLike, note: draft.note || null } : e,
        );
        ok = await saveList(next, `Saved ${draft.term}.`);
      } else if (mode.kind === "add") {
        const next = glossaryWithSuggestion(entries, { term: draft.term, kind: "new", soundsLike: draft.soundsLike, note: draft.note || null });
        ok = await saveList(next, `Added ${draft.term}.`);
      }
      if (ok) setDialog(null);
    } finally {
      setBusy(false);
    }
  };

  const termActions = (e: Entry): RowAction[] => [
    {
      label: "Edit",
      run: () => {
        setError(null);
        setDialog({ mode: { kind: "edit", original: e.term }, initial: { term: e.term, soundsLike: e.soundsLike, note: e.note ?? "" } });
      },
    },
    {
      label: "Remove",
      tone: "danger",
      confirm: { title: `Remove ${e.term}?`, confirmLabel: "Remove", message: "Notes stop spelling it this way, and the transcript stops correcting its forms." },
      run: async () => {
        const ok = await saveList(entries.filter((x) => x.term !== e.term), `Removed ${e.term}.`);
        return ok ? undefined : { error: "Could not remove the term." };
      },
    },
  ];

  const subLine = (e: Entry) => {
    const parts = [
      e.soundsLike.length ? `Heard as ${e.soundsLike.join(", ")}` : null,
      e.note,
    ].filter(Boolean);
    return parts.length ? parts.join("; ") : undefined;
  };

  const metaLine = (s: Stats) => (
    <span className="text-xs text-muted">
      {saidLine(s)}
      {s.lastSeenAt && (
        <>
          , last <LocalTime at={s.lastSeenAt} format="date" />
        </>
      )}
    </span>
  );

  const suggestionRow = (s: Suggestion) => (
    <ListItem
      key={s.id}
      title={s.term}
      sub={[
        s.kind === "variants" ? `New forms heard: ${s.soundsLike.join(", ")}` : subLine(s),
        saidLine(s.stats).toLowerCase(),
      ]
        .filter(Boolean)
        .join("; ")
        .replace(/^./, (c) => c.toUpperCase())}
      meta={
        <Chip size="sm" tone={s.kind === "variants" ? "info" : "accent"}>
          {s.kind === "variants" ? "More forms" : CATEGORY[s.category ?? "other"] ?? "Term"}
        </Chip>
      }
      trail={
        <span className="flex items-center gap-1">
          <Button size="sm" variant="primary" onClick={() => void quickAccept(s)} aria-label={`Accept ${s.term}`}>
            <Check className="h-4 w-4" aria-hidden="true" />
            Accept
          </Button>
          <Button size="sm" variant="ghost" onClick={() => { setError(null); openAccept(s); }} aria-label={`Edit ${s.term}, then accept`}>
            Edit
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void review(s, "dismiss").then((e) => e && toastError("Could not dismiss", new Error(e.error)))} aria-label={`Dismiss ${s.term}`}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </span>
      }
    />
  );

  return (
    <SettingsGroup
      title="Glossary"
      description={`Names and terms your meetings use, spelled the way you spell them. Notes are written with these spellings, and the transcript corrects the forms listed under “heard as”: whole words only, never inside a longer word or a link.${playground ? "" : " New terms are suggested from your meetings as they end."}`}
      className="mb-8 last:mb-0"
    >
      <div className="flex flex-col gap-4 px-4 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            aria-label="Search the glossary"
            placeholder="Search terms"
            value={query}
            onValueChange={setQuery}
            data-fx-search
            className="min-w-0 flex-1"
          />
          {canEdit && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                setError(null);
                setDialog({ mode: { kind: "add" }, initial: EMPTY_DRAFT });
              }}
              disabled={entries.length >= limits.entriesMax}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Add a term
            </Button>
          )}
        </div>

        {canEdit && entries.length >= limits.entriesMax && (
          <p className="text-xs text-muted">
            A glossary holds at most {limits.entriesMax} terms. Remove one to add another.
          </p>
        )}

        {canEdit && !ai.on && (
          <Alert tone="info" role="note" title="Suggestions are off">
            {playground ? `${PLAYGROUND_OFF}.` : ai.words} Terms you add still correct the transcript, and each term still counts the meetings it was said in.
          </Alert>
        )}

        {canEdit && (queue.length > 0 || data.learning > 0) && (
          <List label="Suggested terms">
            <ListGroup
              label="Suggested from your meetings"
              count={data.suggestions.length}
              aside={
                <span className="flex flex-wrap items-center justify-end gap-1">
                  {data.learning > 0 && (
                    <span className="text-xs text-muted" aria-live="polite">
                      Reading {data.learning} {data.learning === 1 ? "meeting" : "meetings"}…
                    </span>
                  )}
                  {queue.length > 1 && (
                    <>
                      <Button size="sm" onClick={() => setAll({ action: "accept", suggestions: queue })}>
                        <Check className="h-4 w-4" aria-hidden="true" />
                        {query.trim() ? `Accept these ${queue.length}` : "Accept all"}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setAll({ action: "dismiss", suggestions: queue })}>
                        {query.trim() ? `Dismiss these ${queue.length}` : "Dismiss all"}
                      </Button>
                    </>
                  )}
                </span>
              }
            >
              {queue.map(suggestionRow)}
            </ListGroup>
          </List>
        )}

        {terms.length ? (
          <List label="Glossary terms" roving>
            <ListGroup label="Terms" count={data.entries.length}>
              {terms.map((e) => (
                <ListItem
                  key={e.term}
                  title={e.term}
                  sub={subLine(e)}
                  meta={metaLine(e.stats)}
                  trail={canEdit ? <RowActions label={`Actions for ${e.term}`} actions={termActions(e)} /> : undefined}
                />
              ))}
            </ListGroup>
          </List>
        ) : data.entries.length ? (
          <EmptyState bare filtered title="No terms match" hint="Try another word." />
        ) : (
          <EmptyState
            bare
            title="No terms yet"
            hint={
              canEdit
                ? "Add the names of people, products and clients the transcript gets wrong, or accept the ones suggested from your meetings."
                : "A manager can add them."
            }
          />
        )}
        {!canEdit && data.entries.length > 0 && (
          <p className="text-xs text-muted">Only a manager can change the glossary.</p>
        )}
      </div>

      <GlossaryAllDialog review={all} busy={busy} onClose={() => setAll(null)} onConfirm={(forms) => void reviewAll(forms)} />

      <GlossaryTermDialog
        open={!!dialog}
        mode={dialog?.mode ?? { kind: "add" }}
        initial={dialog?.initial ?? EMPTY_DRAFT}
        limits={limits}
        busy={busy}
        error={error}
        onClose={() => {
          setDialog(null);
          setError(null);
        }}
        onSubmit={(d) => void submitDialog(d)}
      />

    </SettingsGroup>
  );
}
