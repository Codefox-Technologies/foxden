"use client";
import { Button, Chip } from "@brand/react/controls";
import { Progress } from "@brand/react/Notice";
import { IMPORT_ACTIVE_STATES } from "@/lib/types";
import type { ImportSummary } from "@/lib/import/contract";
import type { UploadProgress } from "@/lib/import-uploads";
import { OpenLink } from "./OpenLink";
import { importStateWords, percentOf } from "./words";

export interface ImportRowActions {
  onOpen: (meetingId: string) => void;
  /** A failed import on the server: run it again. */
  onRetryImport: (meetingId: string) => void;
  /** A file that did not finish going up: send it again. */
  onRetryUpload: (meetingId: string) => void;
  /** Stop a file that is going up, and drop its meeting. */
  onCancelUpload: (meetingId: string) => void;
}

/** One import: its name, the step it is on, and what can be done about it. */
export function ImportRow({ item, upload, actions }: { item: ImportSummary; upload?: UploadProgress; actions: ImportRowActions }) {
  const uploadFailed = upload?.status === "failed" || upload?.status === "cancelled";
  const going = upload?.status === "queued" || upload?.status === "uploading";
  // The browser knows its own bytes before the server's count catches up.
  const percent = upload ? percentOf(upload.sentBytes, upload.size) : percentOf(item.receivedBytes, item.sizeBytes);
  const failed = uploadFailed || item.state === "failed";
  const error = uploadFailed ? upload?.error : item.error;
  const words = failed
    ? "Failed"
    : upload?.status === "queued"
      ? "Waiting to upload"
      : importStateWords(item.state, item.state === "uploading" ? percent : undefined);
  const active = going || (!failed && IMPORT_ACTIVE_STATES.includes(item.state));

  return (
    <li className="flex items-start gap-3 border-b border-border py-2.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-foreground" title={item.title}>
          {item.title}
        </div>
        <div className={failed ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
          {words}
          {failed && error ? `: ${error}` : ""}
        </div>
        {item.state === "uploading" && !failed && percent !== undefined && (
          <Progress label={`Uploading ${item.title}`} value={percent} showValue size="sm" className="mt-1.5" />
        )}
        {active && !(item.state === "uploading" && percent !== undefined) && (
          <Progress label={`${words} ${item.title}`} indeterminate size="sm" className="mt-1.5" />
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {going && (
          <Button variant="ghost" size="sm" type="button" aria-label={`Cancel ${item.title}`} onClick={() => actions.onCancelUpload(item.meetingId)}>
            Cancel
          </Button>
        )}
        {failed && (
          <Button
            variant="ghost"
            size="sm"
            type="button"
            aria-label={`Retry ${item.title}`}
            onClick={() => (uploadFailed ? actions.onRetryUpload(item.meetingId) : actions.onRetryImport(item.meetingId))}
          >
            Retry
          </Button>
        )}
        {!(upload?.status === "cancelled") && <OpenLink meetingId={item.meetingId} label={`Open ${item.title}`} onOpen={actions.onOpen} />}
      </div>
    </li>
  );
}

/** Imports already made for these recordings: said once, with an Open link, nothing to wait on. */
export function ExistingRow({ item, onOpen }: { item: ImportSummary; onOpen: (meetingId: string) => void }) {
  return (
    <li className="flex items-center gap-3 border-b border-border py-2.5 last:border-b-0">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-foreground" title={item.title}>
          {item.title}
        </div>
        <div className="text-xs text-muted-foreground">Already imported</div>
      </div>
      <Chip size="sm" tone="quiet">Imported</Chip>
      <OpenLink meetingId={item.meetingId} label={`Open ${item.title}`} onOpen={onOpen} />
    </li>
  );
}
