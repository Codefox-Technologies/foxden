"use client";

import { useRef } from "react";
import { ClipboardPaste, Download, Upload } from "lucide-react";
import { buttonClass } from "@brand/react/controls";
import { Popup } from "@/components/popup";
import { PasteText, useRecordUpload } from "./upload";

/**
 * The Profile card's buttons: a new version pasted or uploaded
 * onto the living profile, or the first one, filed as the profile kind so
 * nothing is guessed. Saved at once, like every document.
 */
export function ProfileActions({
  companyId,
  documentId,
  versionId,
}: {
  companyId: string;
  /** The live profile, when there is one: what is saved is its next version. */
  documentId?: string;
  versionId?: string;
}) {
  const { busy, save } = useRecordUpload(
    documentId ? { companyId, documentId } : { companyId, kind: "profile" },
    () => "Profile",
  );
  const picker = useRef<HTMLInputElement>(null);
  const noun = documentId ? "a new version" : "the profile";
  return (
    <>
      {versionId ? (
        <a href={`/api/client-documents/${versionId}/file`} className={buttonClass({ size: "sm", variant: "ghost" })}>
          <Download className="size-3.5" aria-hidden />
          Download
        </a>
      ) : null}
      <Popup
        icon={<ClipboardPaste className="size-3.5" aria-hidden />}
        label={documentId ? "Paste a version" : "Paste the profile"}
        title={documentId ? "Paste a new version of the profile" : "Paste the company's profile"}
        description="Markdown or plain text: what the client sells and to whom, how the business runs, who decides, and what matters to them."
        dialogSize="lg"
      >
        <PasteText
          save={(parts) => save(parts.map((p) => ({ ...p, title: p.title ?? "Profile" })))}
          busy={busy}
          submit={`Save ${noun}`}
          titled={false}
        />
      </Popup>
      <button type="button" className={buttonClass({ size: "sm" })} disabled={busy} onClick={() => picker.current?.click()}>
        <Upload className="size-3.5" aria-hidden />
        {busy ? "Saving…" : "Upload"}
      </button>
      <input
        ref={picker}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void save([{ file, title: "Profile" }]);
        }}
      />
    </>
  );
}
