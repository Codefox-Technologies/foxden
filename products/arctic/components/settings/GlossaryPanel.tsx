"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Plus, X } from "lucide-react";
import { Button, Chip } from "@brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@brand/react/Dialog";
import { EmptyState } from "@brand/react/feedback";
import { FilterMenu, Segmented } from "@brand/react/Filter";
import { SettingsGroup } from "@brand/react/Frame";
import { SearchInput } from "@brand/react/inputs";
import { List, ListGroup, ListItem } from "@brand/react/List";
import { LocalTime } from "@brand/react/LocalTime";
import { Alert } from "@brand/react/Notice";
import { RowActions, type RowAction } from "@brand/react/RowActions";
import { SkeletonRows } from "@brand/react/Skeleton";
import { toast, toastError } from "@brand/react/Toaster";
import { Icon } from "@brand/react/icons";
import { invalidateGlossary } from "@/components/useGlossaryFix";
import { GlossaryTermDialog, type TermDialogMode, type TermDraft } from "./GlossaryTermDialog";
import { filterAndSort, saidLine, type GlossarySort, type HeardFilter } from "@/lib/glossary-list";
import { glossaryWithSuggestion, mergeEntries } from "@/lib/glossary-learn";
import { openLiveStream } from "@/lib/live-stream";
import { slugForMeeting } from "@/lib/utils";
import { usePlayground } from "@/components/Providers";
import { PLAYGROUND_OFF } from "@/lib/playground-copy";

/**
 * The org's meeting glossary: the names and terms its meetings use, how
 * speech recognition mishears each one, and where each was said. Enhance
 * spells them exactly in the notes and recap, and the transcript on screen
 * swaps a listed mishearing for the term (lib/glossary.ts).
 *
 * It grows from meetings: once a meeting is written up, a scan counts every
 * term in it and asks Codefox Admin's gateway for names the glossary lacks
 * (lib/glossary-scan.ts). Those arrive as suggestions at the top, for an admin
 * to accept, correct or dismiss; nothing is added on its own. With AI off the
 * page works by hand and says so.
 *
 * Members read the terms; admins edit them and see the queue. The server
 * decides `canEdit`, and the read-only state here is an affordance, never the
 * check.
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
  status: "pending" | "dismissed";
}

interface Glossary {
  entries: Entry[];
  suggestions: Suggestion[];
  canEdit: boolean;
  ai: { on: boolean; words: string | null };
  learning: number;
  limits: { entriesMax: number; termMax: number; variantsMax: number; noteMax: number };
}

interface Source {
  meetingId: string;
  title: string;
  hits: number;
  seenAt: string;
}

const CATEGORY: Record<string, string> = {
  person: "Person",
  company: "Company",
  product: "Product",
  acronym: "Acronym",
  jargon: "Jargon",
  other: "Term",
};

const SORTS = [
  { value: "said", label: "Most said" },
  { value: "recent", label: "Recent" },
  { value: "name", label: "A to Z" },
];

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
  const [sort, setSort] = useState<GlossarySort>("said");
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [dialog, setDialog] = useState<{ mode: TermDialogMode; initial: TermDraft; suggestion?: Suggestion } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sources, setSources] = useState<{ term: string; list: Source[] | null; hidden: number } | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/settings/glossary", { cache: "no-store" }).catch(() => null);
    if (r?.ok) setData((await r.json()) as Glossary);
  }, []);

  // Live: a scan finishing or another admin's decision refetches.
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

  const heard = (filters.heard ?? "") as HeardFilter;
  const showDismissed = filters.queue === "dismissed";
  const terms = useMemo(
    () => (data ? filterAndSort(data.entries, { query, heard, sort }) : []),
    [data, query, heard, sort],
  );
  const queue = useMemo(
    () =>
      data
        ? filterAndSort(
            data.suggestions.filter((s) => s.status === (showDismissed ? "dismissed" : "pending")),
            { query, sort },
          )
        : [],
    [data, query, sort, showDismissed],
  );

  if (!data) {
    return (
      <SettingsGroup title="Glossary" className="mb-8 last:mb-0">
        <SkeletonRows rows={4} />
      </SettingsGroup>
    );
  }
  const { canEdit, limits, ai } = data;
  const entries = data.entries.map(plain);
  const pendingCount = data.suggestions.filter((s) => s.status === "pending").length;

  /** Save a whole new list, the same PUT the page has always made. */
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

  const review = async (s: Suggestion, action: "accept" | "dismiss" | "restore", edits?: TermDraft) => {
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
    toast(
      action === "accept" ? `Added ${s.term}.` : action === "dismiss" ? `Dismissed ${s.term}.` : `${s.term} is back in suggestions.`,
      { tone: action === "dismiss" ? undefined : "success" },
    );
    return null;
  };

  const quickAccept = async (s: Suggestion) => {
    // Checked here first so a clash opens the dialog to fix it, not a dead toast.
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

  const submitDialog = async (draft: TermDraft, mergeInto?: string) => {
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
      } else if (mode.kind === "merge" && mergeInto) {
        const next = mergeEntries(entries, mode.from, mergeInto);
        ok = !!next && (await saveList(next, `Merged ${mode.from} into ${mergeInto}.`));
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

  const showSources = async (term: string) => {
    setSources({ term, list: null, hidden: 0 });
    const r = await fetch(`/api/settings/glossary/sources?term=${encodeURIComponent(term)}`, { cache: "no-store" }).catch(
      () => null,
    );
    const body = r?.ok ? ((await r.json()) as { sources: Source[]; hidden: number }) : { sources: [], hidden: 0 };
    setSources({ term, list: body.sources, hidden: body.hidden });
  };

  const scanRecent = async () => {
    const r = await fetch("/api/settings/glossary/scan", { method: "POST" }).catch(() => null);
    if (!r?.ok) {
      toastError("Could not start the scan", new Error("The server did not answer."));
      return;
    }
    const { queued } = (await r.json()) as { queued: number };
    toast(queued ? `Reading ${queued} recent ${queued === 1 ? "meeting" : "meetings"} for terms.` : "Every recent meeting was already read.");
    void load();
  };

  const termActions = (e: Entry): RowAction[] => [
    { label: "Where it was said", run: () => showSources(e.term), disabled: e.stats.meetings === 0 },
    {
      label: "Edit",
      hidden: !canEdit,
      run: () => {
        setError(null);
        setDialog({ mode: { kind: "edit", original: e.term }, initial: { term: e.term, soundsLike: e.soundsLike, note: e.note ?? "" } });
      },
    },
    {
      label: "Merge into another term",
      hidden: !canEdit || entries.length < 2,
      run: () => {
        setError(null);
        setDialog({
          mode: { kind: "merge", from: e.term, into: entries.map((x) => x.term).filter((t) => t !== e.term) },
          initial: EMPTY_DRAFT,
        });
      },
    },
    {
      label: "Remove",
      hidden: !canEdit,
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
          {s.status === "pending" ? (
            <>
              <Button size="sm" variant="primary" onClick={() => void quickAccept(s)} aria-label={`Accept ${s.term}`}>
                <Check className="h-4 w-4" aria-hidden="true" />
                Accept
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void review(s, "dismiss").then((e) => e && toastError("Could not dismiss", new Error(e.error)))} aria-label={`Dismiss ${s.term}`}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
              <RowActions
                label={`More for ${s.term}`}
                actions={[
                  { label: "Edit, then accept", run: () => { setError(null); openAccept(s); } },
                  { label: "Where it was said", run: () => showSources(s.term), disabled: s.stats.meetings === 0 },
                ]}
              />
            </>
          ) : (
            <Button size="sm" onClick={() => void review(s, "restore").then((e) => e && toastError("Could not restore", new Error(e.error)))}>
              Restore
            </Button>
          )}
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
        <SearchInput
          aria-label="Search the glossary"
          placeholder="Search terms"
          value={query}
          onValueChange={setQuery}
          data-fx-search
        />
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Sort" size="sm" current="true" value={sort} onValueChange={(v) => setSort(v as GlossarySort)} options={SORTS} />
          <FilterMenu
            size="sm"
            value={filters}
            onValueChange={setFilters}
            facets={[
              {
                name: "heard",
                label: "Heard",
                options: [
                  { value: "said", label: "Said in meetings" },
                  { value: "unheard", label: "Not heard yet" },
                ],
              },
              ...(canEdit
                ? [{ name: "queue", label: "Suggestions", options: [{ value: "dismissed", label: "Dismissed" }] }]
                : []),
            ]}
          />
          {canEdit && (
            <Button
              size="sm"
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

        {canEdit && (queue.length > 0 || data.learning > 0 || showDismissed) && (
          <List label="Suggested terms">
            <ListGroup
              label={showDismissed ? "Dismissed suggestions" : "Suggested from your meetings"}
              count={showDismissed ? queue.length : pendingCount}
              aside={
                data.learning > 0 ? (
                  <span className="text-xs text-muted" aria-live="polite">
                    Reading {data.learning} {data.learning === 1 ? "meeting" : "meetings"}…
                  </span>
                ) : undefined
              }
            >
              {queue.map(suggestionRow)}
            </ListGroup>
          </List>
        )}

        {canEdit && ai.on && pendingCount === 0 && data.learning === 0 && !showDismissed && (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-muted">No suggestions waiting. Each meeting is read for new terms once its notes are written.</span>
            <Button size="sm" variant="ghost" onClick={() => void scanRecent()}>
              <Icon name="sparkles" className="h-4 w-4" aria-hidden="true" />
              Read recent meetings
            </Button>
          </div>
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
                  trail={<RowActions label={`Actions for ${e.term}`} actions={termActions(e)} />}
                />
              ))}
            </ListGroup>
          </List>
        ) : data.entries.length ? (
          <EmptyState bare filtered title="No terms match" hint="Try another word, or clear the filter." />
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
        onSubmit={(d, into) => void submitDialog(d, into)}
      />

      <Dialog open={!!sources} onOpenChange={(o) => !o && setSources(null)}>
        <DialogContent size="md">
          <DialogTitle>Where “{sources?.term}” was said</DialogTitle>
          <DialogDescription>Newest first. Only meetings you can open are listed.</DialogDescription>
          {sources?.list === null ? (
            <SkeletonRows rows={3} />
          ) : sources?.list?.length ? (
            <List label={`Meetings that said ${sources.term}`}>
              {sources.list.map((m) => (
                <ListItem
                  key={m.meetingId}
                  title={m.title || "Untitled meeting"}
                  href={`/m/${slugForMeeting({ id: m.meetingId, title: m.title })}`}
                  meta={
                    <span className="text-xs text-muted">
                      {m.hits === 1 ? "once" : `${m.hits} times`}, <LocalTime at={m.seenAt} format="date" />
                    </span>
                  }
                />
              ))}
            </List>
          ) : (
            <EmptyState bare title="No meetings you can open" />
          )}
          {!!sources?.hidden && (
            <p className="text-xs text-muted">
              Also said in {sources.hidden} {sources.hidden === 1 ? "meeting" : "meetings"} you cannot open.
            </p>
          )}
        </DialogContent>
      </Dialog>
    </SettingsGroup>
  );
}
