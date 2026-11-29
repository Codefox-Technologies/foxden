"use client";
import { useState } from "react";
import { Button } from "@brand/react/controls";
import { Alert, Progress } from "@brand/react/Notice";
import { toastError } from "@brand/react/Toaster";
import { api } from "@/lib/api";
import { useImportUploads } from "@/lib/import-uploads";
import { IMPORT_ACTIVE_STATES, type Meeting } from "@/lib/types";
import { importSourceLine, importStateWords, percentOf } from "./words";

/**
 * What an imported meeting says about itself above its notes: where the import
 * is while it runs, why it stopped and a way to run it again, and, once done,
 * where the recording came from. Nothing for a meeting that was not imported.
 */
export function ImportBanner({ meeting }: { meeting: Meeting }) {
  const imp = meeting.import;
  const uploads = useImportUploads();
  const [retrying, setRetrying] = useState(false);
  if (!imp) return null;

  if (IMPORT_ACTIVE_STATES.includes(imp.state)) {
    const mine = uploads.find((u) => u.meetingId === meeting.id);
    const percent = imp.state === "uploading" ? (mine ? percentOf(mine.sentBytes, mine.size) : percentOf(imp.receivedBytes, imp.sizeBytes)) : undefined;
    const words = importStateWords(imp.state, percent);
    return (
      <div className="px-4 pt-3 sm:px-6">
        <Alert tone="info" title={words}>
          <Progress label={words} value={percent ?? 0} indeterminate={percent === undefined} size="sm" />
          <p className="mt-2 text-xs">The transcript and notes appear here when it finishes.</p>
        </Alert>
      </div>
    );
  }

  if (imp.state === "failed") {
    const retry = async () => {
      setRetrying(true);
      try {
        await api.retryImport(meeting.id);
      } catch (e) {
        toastError("Couldn't retry the import", e);
      } finally {
        setRetrying(false);
      }
    };
    return (
      <div className="px-4 pt-3 sm:px-6">
        <Alert
          tone="danger"
          title="Import failed"
          action={
            <Button size="sm" onClick={() => void retry()} loading={retrying} loadingLabel="Retrying…">
              Retry
            </Button>
          }
        >
          {imp.error || "The recording could not be imported."}
        </Alert>
      </div>
    );
  }

  return (
    <p className="px-4 pt-3 text-xs text-muted-foreground sm:px-6">
      {importSourceLine(imp)}
      {imp.sourceUrl && (
        <>
          {" · "}
          <a href={imp.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-foreground">
            Open original
          </a>
        </>
      )}
    </p>
  );
}
