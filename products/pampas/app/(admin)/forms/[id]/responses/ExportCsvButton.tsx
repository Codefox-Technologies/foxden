"use client";

import { useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";
import type { ExportStatus } from "@/lib/exports/status";

const POLL_MS = 2_000;
const TIMEOUT_MS = 120_000;

/** "contact-responses-2026-11-13.csv", dated in the person's own time zone. */
export function exportFileName(formKey: string, now = new Date()): string {
  return `${formKey}-responses-${now.toLocaleDateString("en-CA")}.csv`;
}

/** Data rows in a built CSV: every row ends in CRLF and cells never hold a CR (csvCell strips it), so header + n rows = n + 1. */
export function csvRowCount(csv: string): number {
  return Math.max(0, (csv.match(/\r\n/g)?.length ?? 0) - 1);
}

/** Fetch the signed CSV and save it under our own name; 0 when it has no rows, and then nothing is saved. */
async function saveCsv(url: string, fileName: string): Promise<number> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("The file could not be downloaded.");
  const bytes = await response.arrayBuffer();
  const rows = csvRowCount(new TextDecoder().decode(bytes));
  if (rows === 0) return 0;
  const href = URL.createObjectURL(new Blob([bytes], { type: "text/csv;charset=utf-8" }));
  Object.assign(document.createElement("a"), { href, download: fileName }).click();
  globalThis.setTimeout(() => URL.revokeObjectURL(href), 10_000);
  return rows;
}

/**
 * One click: start the export, poll the job worker until the file is ready
 * (see lib/exports/run.ts), then save it. Gives up after two minutes; an
 * empty export says so rather than saving a header-only file.
 */
export function ExportCsvButton({
  start,
  checkStatus,
  formKey,
  filtered = false,
  disabledReason,
}: {
  start: () => Promise<{ id: string }>;
  checkStatus: (exportId: string) => Promise<ExportStatus>;
  formKey: string;
  /** The list is narrowed, so the file holds the rows it shows rather than every response. */
  filtered?: boolean;
  /** Why exporting is not offered for this view; the button is disabled and says so. */
  disabledReason?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run() {
    setBusy(true);
    setFailed(false);
    try {
      const { id } = await start();
      const deadline = Date.now() + TIMEOUT_MS;
      let status: ExportStatus;
      do {
        await new Promise((resolve) => globalThis.setTimeout(resolve, POLL_MS));
        status = await checkStatus(id);
      } while (status.status === "pending" && Date.now() < deadline);

      if (status.status === "pending") {
        setFailed(true);
        toast("The export is taking too long", { tone: "danger", description: "It may still finish. Try again in a few minutes." });
      } else if (status.status === "failed" || !status.url) {
        setFailed(true);
        toast("The export failed", { tone: "danger", description: "Try again." });
      } else {
        const rows = await saveCsv(status.url, exportFileName(formKey));
        if (rows === 0) toast("No responses to export", { description: "The file would be empty, so nothing was downloaded." });
        else toast(`CSV downloaded, ${rows.toLocaleString("en-GB")} ${rows === 1 ? "response" : "responses"}`, { tone: "success" });
      }
    } catch (err) {
      if (isRedirect(err)) throw err;
      setFailed(true);
      toastError("Could not export the responses", err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      loading={busy}
      loadingLabel="Preparing export…"
      leading={<Icon name="download" />}
      disabled={disabledReason !== undefined}
      title={disabledReason ?? (filtered ? "Exports the responses the current filters show" : undefined)}
      onClick={() => void run()}
    >
      {failed ? "Retry export" : filtered ? "Export filtered CSV" : "Export CSV"}
    </Button>
  );
}
