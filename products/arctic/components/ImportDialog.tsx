"use client";
import { isEmailAddress } from "@codefox/shared/email/address.ts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { X, Upload } from "lucide-react";
import { Button, IconButton } from "@brand/react/controls";
import { Dialog, DialogContent, DialogTitle } from "@brand/react/Dialog";
import { Alert } from "@brand/react/Notice";
import { Accordion } from "@brand/react/Navigation";
import { TabPanel, Tabs } from "@brand/react/Tabs";
import { FileDrop, FileList } from "@brand/react/FileDrop";
import { Field } from "@brand/react/Form";
import { Input } from "@brand/react/inputs";
import { DateInput } from "@brand/react/DateField";
import { TagInput } from "@brand/react/TagInput";
import { toastError } from "@brand/react/Toaster";
import { VISIBILITY_ORDER } from "@codefox/shared/access";
import { ArcticMark } from "./Logo";
import { api } from "@/lib/api";
import { accessControlsVisible, accessLabel } from "@/lib/access-ui";
import {
  IMPORT_ACCEPT,
  IMPORT_MAX_ATTENDEES,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_ITEMS,
  type CreateImportsResponse,
  type ImportItemInput,
  type ImportSourcesState,
  type ImportSummary,
} from "@/lib/import/contract";
import { cancelUpload, enqueueUploads, retryUpload, useImportUploads } from "@/lib/import-uploads";
import { IMPORT_ACTIVE_STATES, type MeetingVisibility } from "@/lib/types";
import { ExistingRow, ImportRow, type ImportRowActions } from "./import/ProgressList";
import { PillGroup } from "./NewMeetingDialog";
import { RecordPane } from "./import/RecordPane";

export type ImportTab = "upload" | "record";

const POLL_MS = 2500;

interface Chosen {
  id: string;
  file: File;
  recorded: boolean;
}

interface Batch {
  created: ImportSummary[];
  existing: ImportSummary[];
  rejected: CreateImportsResponse["rejected"];
}

const accessOptions = (orgLabel: string): readonly { id: MeetingVisibility; label: string }[] =>
  VISIBILITY_ORDER.map((v) => ({ id: v, label: accessLabel(v, orgLabel) }));

/** Parakeet hears every language but Arabic; the Arabic model is the install's option (lib/arabic.ts). */
const LANGUAGE_OPTIONS: readonly { id: "auto" | "ar"; label: string }[] = [
  { id: "auto", label: "Any other language" },
  { id: "ar", label: "Arabic" },
];

const isActive = (s: ImportSummary) => IMPORT_ACTIVE_STATES.includes(s.state);

/** A day picked in the date field, as the noon of that day where the person is (a date, not an hour). */
function dayToIso(day: string): string | undefined {
  const d = new Date(`${day}T12:00:00`);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function ImportDialog({
  onClose,
  onImported,
  onOpenMeeting,
  authConfigured,
  orgLabel,
}: {
  onClose: () => void;
  onImported: (meetingIds: string[]) => void;
  onOpenMeeting: (meetingId: string) => void;
  authConfigured: boolean;
  orgLabel: string;
}) {
  const [tab, setTab] = useState<ImportTab>("upload");
  const [sources, setSources] = useState<ImportSourcesState | null>(null);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [recent, setRecent] = useState<ImportSummary[]>([]);
  const [recentOpen, setRecentOpen] = useState(false);
  const [files, setFiles] = useState<Chosen[]>([]);
      const [visibility, setVisibility] = useState<MeetingVisibility>("private");
  const [attendees, setAttendees] = useState<string[]>([]);
  const [attendeesError, setAttendeesError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [language, setLanguage] = useState<"auto" | "ar">("auto");
  const [day, setDay] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const uploads = useImportUploads();

  const showAccess = accessControlsVisible({ authConfigured, isOwner: true });
  const total = files.length;
  const single = total === 1;

  const refresh = useCallback(async () => {
    try {
      const r = await api.listImports();
      setSources(r.sources);
      setSourcesError(null);
      setRecent(r.imports);
      return r;
    } catch (e) {
      setSourcesError(e instanceof Error ? e.message : "Couldn't check for imports on this server");
      return null;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void refresh().then((r) => {
      if (alive && r?.imports.some(isActive)) setRecentOpen(true);
    });
    return () => {
      alive = false;
    };
  }, [refresh]);

  const batchIds = useMemo(() => new Set(batch?.created.map((c) => c.meetingId) ?? []), [batch]);
  const batchItems: ImportSummary[] = useMemo(
    () =>
      (batch?.created ?? [])
        .filter((c) => !dismissed.has(c.meetingId))
        .map((c) => recent.find((r) => r.meetingId === c.meetingId) ?? c),
    [batch, recent, dismissed],
  );
  const recentOthers = useMemo(() => recent.filter((r) => !batchIds.has(r.meetingId) && !dismissed.has(r.meetingId)), [recent, batchIds, dismissed]);
  const uploadOf = (id: string) => uploads.find((u) => u.meetingId === id);

  const working =
    batchItems.some((i) => isActive(i)) || recentOthers.some(isActive) || uploads.some((u) => u.status === "queued" || u.status === "uploading");
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [working, refresh]);

  const addFiles = (picked: File[], recorded = false) =>
    setFiles((prev) => {
      const seen = new Set(prev.map((c) => `${c.file.name}:${c.file.size}:${c.file.lastModified}`));
      const fresh = picked
        .filter((f) => !seen.has(`${f.name}:${f.size}:${f.lastModified}`))
        .map((file) => ({ id: `${file.name}:${file.size}:${file.lastModified}:${Math.random().toString(36).slice(2, 8)}`, file, recorded }));
      return [...prev, ...fresh];
    });

  const changeAttendees = (next: string[]) => {
    const bad = next.find((v) => !isEmailAddress(v.trim()));
    setAttendees(next.filter((v) => v !== bad));
    setAttendeesError(bad ? `"${bad}" is not an email address.` : null);
  };

  const submit = async () => {
    if (creating || total === 0) return;
    if (total > IMPORT_MAX_ITEMS) {
      setError(`Import up to ${IMPORT_MAX_ITEMS} recordings at a time.`);
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const items = files.map(
        ({ file, recorded }): ImportItemInput => ({
          kind: "upload",
          name: file.name,
          sizeBytes: file.size,
          mimeType: file.type || undefined,
          lastModified: new Date(file.lastModified || Date.now()).toISOString(),
          ...(recorded ? { recorded: true } : {}),
        }),
      );
      const res = await api.createImports({
        items,
        visibility: showAccess ? visibility : undefined,
        attendees: attendees.length > 0 ? attendees : undefined,
        title: single && title.trim() ? title.trim() : undefined,
        startedAt: single && day ? dayToIso(day) : undefined,
        language: sources?.arabic && language === "ar" ? "ar" : undefined,
      });

      // Each created upload takes the chosen file with its name and size.
      const waiting = new Map<string, File[]>();
      for (const { file } of files) {
        const k = `${file.name}:${file.size}`;
        waiting.set(k, [...(waiting.get(k) ?? []), file]);
      }
      const toSend: { meetingId: string; file: File }[] = [];
      for (const c of res.created) {
        const file = waiting.get(`${c.name}:${c.sizeBytes}`)?.shift();
        if (file) toSend.push({ meetingId: c.meetingId, file });
      }
      enqueueUploads(toSend);

      setBatch({ created: res.created, existing: res.existing, rejected: res.rejected });
      setFiles([]);
      setAttendees([]);
      setAttendeesError(null);
      setTitle("");
      setDay("");
      onImported(res.created.map((c) => c.meetingId));
      void refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start the import");
      toastError("Couldn't start the import", e);
    } finally {
      setCreating(false);
    }
  };

  const actions: ImportRowActions = {
    onOpen: (id) => {
      onOpenMeeting(id);
    },
    onRetryImport: (id) => {
      api
        .retryImport(id)
        .then(() => refresh())
        .catch((e) => toastError("Couldn't retry the import", e));
    },
    onRetryUpload: (id) => retryUpload(id),
    onCancelUpload: (id) => {
      cancelUpload(id);
      setDismissed((prev) => new Set(prev).add(id));
      api
        .remove(id)
        .then(() => onImported([]))
        .catch((e) => toastError("Couldn't remove the cancelled import", e));
    },
  };

  const doneCount = batchItems.filter((i) => i.state === "done").length;
  const inProgress = batch !== null;

  return (
    <Dialog open onClose={onClose}>
      <DialogContent className="fx-dialog-flush" size="lg">
        <div className="flex items-center justify-between border-b border-border px-4 py-3.5 sm:px-5">
          <div className="flex items-center gap-2">
            <ArcticMark size={20} />
            <DialogTitle className="font-display text-base font-semibold text-foreground">Import recordings</DialogTitle>
          </div>
          <IconButton onClick={onClose} aria-label="Close">
            <X className="h-4 w-4" />
          </IconButton>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="contents"
        >
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
            {inProgress ? (
              <section aria-label="Import progress" className="flex flex-col gap-1">
                <p className="sr-only" role="status">
                  {doneCount} of {batchItems.length} imports finished
                </p>
                {(batch.created.length > 0 || batch.existing.length > 0) && (
                  <ul className="m-0 list-none p-0">
                    {batchItems.map((item) => (
                      <ImportRow key={item.meetingId} item={item} upload={uploadOf(item.meetingId)} actions={actions} />
                    ))}
                    {batch.existing.map((item) => (
                      <ExistingRow key={item.meetingId} item={item} onOpen={onOpenMeeting} />
                    ))}
                  </ul>
                )}
                {batch.rejected.length > 0 && (
                  <Alert tone="danger" title="Could not import" className="mt-2">
                    <ul className="m-0 list-none p-0">
                      {batch.rejected.map((r, n) => (
                        <li key={n} className="break-words">
                          {r.input}: {r.error}
                        </li>
                      ))}
                    </ul>
                  </Alert>
                )}
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  You can close this. Uploads keep going while this page is open, and the rest runs on the server. Each meeting appears in your list
                  with its transcript and notes when it finishes.
                </p>
              </section>
            ) : (
              <>
                {recent.length > 0 && (
                  <Accordion
                    flush
                    className="mb-3"
                    value={recentOpen ? ["recent"] : []}
                    onValueChange={(v) => setRecentOpen(v.includes("recent"))}
                    items={[
                      {
                        value: "recent",
                        title: "Recent imports",
                        meta: `${recent.length}`,
                        content: (
                          <ul className="m-0 list-none p-0" aria-label="Recent imports">
                            {recent.map((item) =>
                              dismissed.has(item.meetingId) ? null : (
                                <ImportRow key={item.meetingId} item={item} upload={uploadOf(item.meetingId)} actions={actions} />
                              ),
                            )}
                          </ul>
                        ),
                      },
                    ]}
                  />
                )}

                <Tabs
                  label="Import from"
                  value={tab}
                  onValueChange={(v) => setTab(v as ImportTab)}
                  items={[
                    { value: "upload", label: "Upload" },
                    { value: "record", label: "Record" },
                  ]}
                >
                  <TabPanel value="upload" className="pt-3">
                    <FileDrop
                      multiple
                      accept={IMPORT_ACCEPT}
                      maxSize={IMPORT_MAX_BYTES}
                      label="Drop audio or video files here"
                      onFiles={(picked) => addFiles(picked)}
                    />
                  </TabPanel>

                  <TabPanel value="record" className="pt-3">
                    <RecordPane onAdd={(file) => addFiles([file], true)} />
                  </TabPanel>
                </Tabs>

                {sourcesError && (
                  <Alert tone="warning" className="mt-3">
                    {sourcesError}
                  </Alert>
                )}

                {files.length > 0 && (
                  <div className="mt-4">
                    <div className="mb-1 text-xs font-medium text-muted">Files to upload</div>
                    <FileList
                      files={files.map(({ id, file }) => ({ id, name: file.name, type: file.type, size: file.size, status: "queued" as const }))}
                      onRemove={(f) => setFiles((prev) => prev.filter((c) => c.id !== f.id))}
                    />
                  </div>
                )}

                <div className="mt-4 border-t border-border pt-1">
                  {showAccess && (
                    <PillGroup label="Who can see this" options={accessOptions(orgLabel)} value={visibility} onChange={setVisibility} />
                  )}
                  {sources?.arabic && (
                    <PillGroup label="Spoken language" options={LANGUAGE_OPTIONS} value={language} onChange={setLanguage} />
                  )}
                  <div className="mt-4">
                    <Field
                      label="People in this meeting"
                      optional
                      error={attendeesError}
                      hint={`Their email addresses. The meeting is matched to them in your CRM, and speakers are named from them. Applies to every recording in this import.${showAccess && visibility === "private" ? " Naming them gives them no access: at Only you, share the meeting with them by name afterwards." : ""}`}
                    >
                      <TagInput value={attendees} max={IMPORT_MAX_ATTENDEES} onValueChange={changeAttendees} placeholder="name@company.com" />
                    </Field>
                  </div>
                  {single && (
                    <div className="mt-4 grid gap-3 sm:grid-cols-2">
                      <Field label="Title" optional>
                        <Input value={title} onValueChange={setTitle} placeholder="The recording's name" />
                      </Field>
                      <DateInput label="Date" value={day} onValueChange={setDay} clearable hint="Empty keeps the recording's own date." />
                    </div>
                  )}
                </div>

                {total > IMPORT_MAX_ITEMS && (
                  <Alert tone="warning" className="mt-3">
                    You picked {total} recordings. Import up to {IMPORT_MAX_ITEMS} at a time.
                  </Alert>
                )}
                {error && (
                  <Alert tone="danger" live="assertive" className="mt-3">
                    {error}
                  </Alert>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-border px-4 py-3 sm:px-5">
            {inProgress ? (
              <>
                <Button variant="ghost" size="sm" type="button" onClick={() => setBatch(null)}>
                  Import more
                </Button>
                <Button variant="primary" size="sm" type="button" onClick={onClose}>
                  Done
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" size="sm" type="button" onClick={onClose}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  type="submit"
                  loading={creating}
                  loadingLabel="Starting…"
                  disabled={total === 0 || total > IMPORT_MAX_ITEMS}
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  {total === 0 ? "Import recordings" : `Import ${total} recording${total === 1 ? "" : "s"}`}
                </Button>
              </>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
