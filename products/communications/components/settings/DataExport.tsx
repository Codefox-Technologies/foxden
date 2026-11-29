"use client";
import { useState } from "react";
import { api } from "@/lib/client/api";
import type { StaffWorkspace } from "@/lib/client/types";
import { Button, Card } from "@/packages/brand/react/controls";
import { toastError } from "@/packages/brand/react/Toaster";
import { SettingsScreen } from "./SettingsScreen";
import "./settings.css";

export function DataExport({ workspace }: { workspace: StaffWorkspace }) {
  return (
    <SettingsScreen
      title="Data export"
      description="Download everything this instance holds as a single JSON file you can keep or move elsewhere."
      managedBy="export instance data"
      admin={workspace.user.role === "admin"}
    >
      <ExportCard userId={workspace.user.id} />
    </SettingsScreen>
  );
}

function ExportCard({ userId }: { userId: string }) {
  const [busy, setBusy] = useState(false);

  async function download() {
    if (busy) return;
    setBusy(true);
    try {
      // Same endpoint an operator could curl (CUL-6); hand it to the browser as a file.
      const data = await api<unknown>("/export", { headers: { "X-Communications-User": userId } });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `culpeo-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toastError("The export was not prepared.", err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card role="region" aria-label="One file, everything in it" title="One file, everything in it" subtitle="Nothing is sent anywhere: the browser builds the file from the response.">
      <div className="settings-body">
        <ul className="settings-checklist">
          <li data-done="true">Conversations and every message in them</li>
          <li data-done="true">Contacts</li>
          <li data-done="true">Knowledge sources, with their original files</li>
        </ul>
        <p className="fx-hint">
          Passwords, sessions and the connector credentials are never included: nothing in the file can be used to
          sign in or to post anywhere.
        </p>
        <div className="fx-page-actions">
          <Button type="button" variant="primary" loading={busy} loadingLabel="Preparing…" onClick={download}>
            Download data export
          </Button>
        </div>
      </div>
    </Card>
  );
}
