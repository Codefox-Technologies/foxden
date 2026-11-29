"use client";
import { useState, type ReactNode } from "react";
import { Button, Chip } from "@brand/react/controls";
import { Alert } from "@brand/react/Notice";
import { Checkbox } from "@brand/react/Choice";
import { Field } from "@brand/react/Form";
import { Textarea } from "@brand/react/inputs";
import { toastError } from "@brand/react/Toaster";
import { api } from "@/lib/api";
import { IMPORT_MAX_ITEMS, IMPORT_MAX_LINKS, type ResolvedImportItem, type ResolveImportsResponse } from "@/lib/import/contract";
import { formatBytes, formatDate, formatDuration } from "@codefox/shared/format";
import { OpenLink } from "./OpenLink";

function metaLine(i: ResolvedImportItem): string {
  return [
    i.sizeBytes !== undefined ? formatBytes(i.sizeBytes) : null,
    i.createdAt ? formatDate(i.createdAt) : null,
    i.durationSec ? formatDuration(i.durationSec, { minutes: true }) : null,
    i.container ? `From ${i.container}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * Paste links, find the recordings behind them, tick the ones to import. Shared
 * by the Google Drive and Link tabs: they differ in their words and in what the
 * server resolves, not in how a person chooses.
 */
export function ResolvePane({
  id,
  label,
  placeholder,
  intro,
  onSelection,
  onOpenMeeting,
}: {
  id: string;
  label: string;
  placeholder: string;
  intro?: ReactNode;
  /** The ticked recordings, as the create request wants them, on every change. */
  onSelection: (items: ResolvedImportItem[]) => void;
  onOpenMeeting: (meetingId: string) => void;
}) {
  const [text, setText] = useState("");
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ResolveImportsResponse | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());

  // Every change of what is ticked tells the dialog in the same event, so its count never trails this list by a render.
  const select = (items: ResolveImportsResponse["items"], next: ReadonlySet<string>) => {
    setTicked(next);
    onSelection(items.filter((i) => next.has(i.key) && !i.existingMeetingId));
  };

  const find = async () => {
    const urls = text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (urls.length === 0) {
      setError("Paste at least one link first.");
      return;
    }
    if (urls.length > IMPORT_MAX_LINKS) {
      setError(`Paste up to ${IMPORT_MAX_LINKS} links at a time.`);
      return;
    }
    setResolving(true);
    setError(null);
    try {
      const r = await api.resolveImports(urls);
      setResult(r);
      select(r.items, new Set(r.items.filter((i) => !i.existingMeetingId).map((i) => i.key)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't look those links up");
      toastError("Couldn't look those links up", e);
    } finally {
      setResolving(false);
    }
  };

  const selectable = result ? result.items.filter((i) => !i.existingMeetingId) : [];

  return (
    <div className="flex flex-col gap-3">
      {intro}
      <Field label={label}>
        <Textarea
          id={`${id}-links`}
          rows={4}
          value={text}
          onValueChange={(v) => {
            setText(v);
            if (error) setError(null);
          }}
          placeholder={placeholder}
          spellCheck={false}
        />
      </Field>
      <div>
        <Button size="sm" type="button" onClick={() => void find()} loading={resolving} loadingLabel="Looking…" disabled={!text.trim()}>
          Find recordings
        </Button>
      </div>
      {error && <Alert tone="danger" live="assertive">{error}</Alert>}

      {result && (
        <div className="flex flex-col gap-2">
          {result.errors.length > 0 && (
            <Alert tone="warning" title="Some links did not work">
              <ul className="m-0 list-none p-0">
                {result.errors.map((e, n) => (
                  <li key={n} className="break-words">
                    {e.url}: {e.error}
                  </li>
                ))}
              </ul>
            </Alert>
          )}
          {result.truncated && (
            <Alert tone="info">
              A folder or playlist held more than {IMPORT_MAX_ITEMS} recordings. Only the first {IMPORT_MAX_ITEMS} are listed.
            </Alert>
          )}
          {result.items.length === 0 ? (
            <p className="text-xs text-muted-foreground">No audio or video recordings were found at those links.</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground" aria-live="polite">
                  {selectable.filter((i) => ticked.has(i.key)).length} of {selectable.length} selected
                </span>
                <span className="flex gap-1">
                  <Button variant="ghost" size="sm" type="button" onClick={() => select(result.items, new Set(selectable.map((i) => i.key)))}>
                    Select all
                  </Button>
                  <Button variant="ghost" size="sm" type="button" onClick={() => select(result.items, new Set())}>
                    Select none
                  </Button>
                </span>
              </div>
              <ul className="m-0 flex list-none flex-col divide-y divide-border rounded-md border border-border p-0" aria-label="Recordings found">
                {result.items.map((i) => (
                  <li key={i.key} className="flex items-start gap-2 px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <Checkbox
                        label={<span className="break-words">{i.name}</span>}
                        description={metaLine(i) || undefined}
                        checked={!i.existingMeetingId && ticked.has(i.key)}
                        disabled={Boolean(i.existingMeetingId)}
                        onCheckedChange={(on) => {
                          const next = new Set(ticked);
                          if (on) next.add(i.key);
                          else next.delete(i.key);
                          select(result.items, next);
                        }}
                      />
                    </div>
                    {i.existingMeetingId && (
                      <span className="flex shrink-0 items-center gap-1">
                        <Chip size="sm" tone="quiet">Imported</Chip>
                        <OpenLink meetingId={i.existingMeetingId} label={`Open ${i.name}`} onOpen={onOpenMeeting} />
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
