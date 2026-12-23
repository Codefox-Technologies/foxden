"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { refused } from "@/components/shell/answers";
import { buttonClass } from "@/packages/brand/react/controls";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { errorMessage, toast } from "@/packages/brand/react/Toaster";
import type { GuideFileType } from "@/lib/db/schema";
import { GUIDE_COPY, GUIDE_LIMITS } from "@/lib/guides/words";
import { GuideThumb } from "./GuideThumb";
import "./guides.css";

/** The PDF viewer, with pdfjs, only on this page and only in the browser. */
const GuidePdf = dynamic(() => import("./GuidePdf"), { ssr: false, loading: () => <p className="growth-muted">Loading the pages…</p> });

export interface GuideFileView {
  id: string;
  name: string;
  type: GuideFileType;
  /** "PDF, 2.1 MB". */
  size: string;
  number: number;
}

/** By name; the server reads the bytes, whatever is picked. */
const ACCEPT = ".pdf,.epub,.docx,.xlsx,.pptx";

/** People get the file exactly as it is. The server reads what the file is from its bytes. */
export function GuideFile({ guideId, file, disabled }: { guideId: string; file: GuideFileView | null; disabled: boolean }) {
  const router = useRouter();
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string>();
  const href = `/api/guides/${guideId}/file`;

  const upload = async (files: File[]) => {
    const picked = files[0];
    if (!picked) return;
    setUploading(true);
    setError(undefined);
    try {
      const form = new FormData();
      form.append("file", picked);
      const res = await fetch(href, { method: "POST", body: form, credentials: "same-origin" });
      const body = (await res.json().catch(() => ({}))) as { error?: string; current?: boolean };
      if (!res.ok) {
        setError(refused(body, "The file could not be uploaded. Try again."));
        return;
      }
      toast(file ? "The new file is the guide's now." : "The guide has its file.", { tone: "success" });
      router.refresh();
    } catch (err) {
      setError(refused({ error: errorMessage(err) }));
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="growth-stack">
      {file ? (
        <>
          <div className="growth-guide-file">
            <GuideThumb cover={null} type={file.type} />
            <div className="growth-guide-file-words">
              <span className="growth-guide-file-name">{file.name}</span>
              <span className="growth-guide-file-meta">
                {file.size}, file {file.number}
              </span>
            </div>
            <a className={buttonClass({ variant: "secondary", size: "sm" })} href={href} download>
              <Icon name="download" /> Download
            </a>
          </div>
          {file.type === "pdf" ? (
            <div className="growth-guide-pages">
              <GuidePdf src={`${href}?file=${file.id}`} label={file.name} />
            </div>
          ) : null}
        </>
      ) : null}
      <FileDrop
        accept={ACCEPT}
        maxSize={GUIDE_LIMITS.bytes}
        label={file ? "Drop or paste a new file here to replace it" : "Drop or paste the guide's file here"}
        chooseLabel={file ? "Replace the file" : "Choose a file"}
        uploading={uploading}
        disabled={disabled}
        error={error}
        onFiles={(files) => void upload(files)}
      />
      <Alert tone="info">{GUIDE_COPY.asIs}</Alert>
    </div>
  );
}
