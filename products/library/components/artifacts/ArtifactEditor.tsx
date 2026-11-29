"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type ChangeEvent } from "react";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { useChordSubmit } from "@/packages/brand/react/submit-chord";
import type { ArtifactSaved } from "@/lib/artifacts/write";
import { DownloadIcon } from "@/components/icons";
import { ArtifactFrame } from "./ArtifactFrame";
import { artifactSourceAction } from "./actions";
import { SaveNotes } from "./SaveNotes";
import { VersionFrame } from "./VersionFrame";

/** What a new artifact starts from: a section and a reader field, so both are there to copy. */
const STARTER = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Untitled</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; line-height: 1.5; }
  section { padding: 48px 24px; max-width: 760px; margin: 0 auto; }
</style>
</head>
<body>
<section data-section="intro">
  <h1>Hello <span data-reader-field="first_name">there</span></h1>
  <p>Write the page here. Each section marked data-section is one a room counts reading time for.</p>
</section>
</body>
</html>
`;

interface Props {
  pageId: string;
  title: string;
  guard: string;
  /** The latest version, which a save replaces; null for an artifact with none yet. */
  version: number | null;
  reader: Record<string, string>;
}

/**
 * An editor's artifact (design §10): the latest version in its frame, and beside it the way to change
 * it. Edit source opens the HTML beside a live preview (drawn from the unsaved source, in the same
 * sandbox); Upload takes one HTML file or a zip with an index.html and the files it uses, and Download
 * hands the latest version back as that zip. A save names the version it replaces, so a colleague's save
 * in between is refused rather than overwritten.
 */
export function ArtifactEditor({ pageId, title, guard, version, reader }: Props) {
  const router = useRouter();
  // A new one starts at its ways to begin (owner: it opened on a wall of HTML), not in the source.
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  const [shown, setShown] = useState("");
  const [drawn, setDrawn] = useState(0);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<ArtifactSaved | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const base = version === null ? "none" : String(version);

  const begin = () => {
    setSource(STARTER);
    setShown(STARTER);
    setEditing(true);
  };

  const open = async () => {
    setSaved(null);
    if (source === null && version !== null) {
      let got;
      try {
        got = await artifactSourceAction(pageId, version);
      } catch (error) {
        return void toastError("Could not open the source", error);
      }
      if ("error" in got) return void toastError("Could not open the source", new Error(got.error));
      setSource(got.html);
      setShown(got.html);
    }
    setEditing(true);
  };

  const send = async (body: BodyInit, what: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/artifacts/${pageId}?base=${base}`, { method: "POST", body });
      const answer = (await res.json()) as ArtifactSaved | { error: string; message: string };
      if (!res.ok || !("ok" in answer)) {
        toast("message" in answer ? answer.message : `Could not save the ${what}.`, { tone: "danger" });
        return;
      }
      setSaved(answer);
      setEditing(false);
      setSource(null);
      toast(`Saved as version ${answer.version}.`, { tone: "success" });
      router.refresh();
    } catch (err) {
      toastError(`Could not save the ${what}.`, err);
    } finally {
      setBusy(false);
    }
  };

  const preview = () => {
    setShown(source ?? "");
    setDrawn((n) => n + 1);
  };
  const chord = useChordSubmit(preview);

  const upload = (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0];
    event.target.value = "";
    if (chosen) void send(chosen, "upload");
  };

  const picker = <input ref={file} type="file" accept=".html,.htm,.zip,text/html,application/zip" hidden aria-label="HTML or zip to upload" onChange={upload} />;
  // Nothing saved yet, and nothing begun: what an interactive page is, and the ways to make one.
  if (version === null && !editing) {
    return (
      <div className="lib-artifact-view">
        <section className="lib-artifact-start" aria-labelledby={`start-${pageId}`}>
          <h2 id={`start-${pageId}`}>An interactive page is a small web page of its own</h2>
          <p>A calculator, an offer a client clicks through, a chart that moves. It is written in HTML, and shown here in a safe frame that cannot reach the rest of Vulpes.</p>
          <ul className="lib-artifact-ways">
            <li>
              <span className="lib-artifact-way-icon" aria-hidden><Icon name="upload" size={18} /></span>
              <strong>Upload one you have</strong>
              <span>An HTML file, or a zip with an index.html and the files it uses.</span>
              <Button size="sm" variant="primary" onClick={() => file.current?.click()} loading={busy} loadingLabel="Uploading">Upload HTML or zip</Button>
            </li>
            <li>
              <span className="lib-artifact-way-icon" aria-hidden><Icon name="code-xml" size={18} /></span>
              <strong>Write it here</strong>
              <span>Start from a short example, with a preview beside it as you go.</span>
              <Button size="sm" onClick={begin}>Start from an example</Button>
            </li>
            <li>
              <span className="lib-artifact-way-icon" aria-hidden><Icon name="bot" size={18} /></span>
              <strong>Have an assistant build it</strong>
              <span>An AI assistant connected to Vulpes can write one into this page. Ask it for what you want, and name this page.</span>
            </li>
          </ul>
        </section>
        {picker}
      </div>
    );
  }

  return (
    <div className="lib-artifact-view">
      <div className="lib-artifact-tools" role="toolbar" aria-label="Interactive page">
        {!editing && <Button size="sm" onClick={open}>Edit source</Button>}
        <Button size="sm" variant="secondary" onClick={() => file.current?.click()} loading={busy && !editing} loadingLabel="Uploading">
          Upload HTML or zip
        </Button>
        {version !== null && <DownloadFolder pageId={pageId} version={version} />}
        {picker}
      </div>
      {saved && <SaveNotes saved={saved} />}
      {editing ? (
        <div className="lib-artifact-edit">
          <div className="lib-artifact-pane">
            <label className="fx-label" htmlFor={`source-${pageId}`}>Source</label>
            <textarea
              id={`source-${pageId}`}
              className="fx-textarea lib-artifact-source"
              value={source ?? ""}
              onChange={(e) => setSource(e.target.value)}
              onKeyDown={chord}
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
            />
            <div className="lib-row">
              <Button size="sm" variant="primary" loading={busy} loadingLabel="Saving" onClick={() => source !== null && void send(new Blob([source], { type: "text/html" }), "page")}>
                Save version
              </Button>
              <Button size="sm" onClick={preview}>Preview</Button>
              <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          </div>
          <div className="lib-artifact-pane" aria-label="Preview">
            <ArtifactFrame
              title={`Preview of ${title}`}
              guard={guard}
              reader={reader}
              drawKey={drawn}
              mint={async () => {
                // Drawn only while editing, so each preview is one the person asked for: the frame says it in place, the toast says it too.
                try {
                  const res = await fetch(`/api/artifacts/${pageId}/preview?base=${base}`, { method: "POST", body: shown });
                  const answer = await res.json();
                  if (res.ok) return answer;
                  toastError("Could not preview it", Object.assign(new Error(answer.message ?? ""), { status: res.status }));
                  return { error: answer.message ?? "Could not preview it." };
                } catch (error) {
                  toastError("Could not preview it", error);
                  throw error;
                }
              }}
            />
          </div>
        </div>
      ) : (
        version !== null && <VersionFrame pageId={pageId} version={version} title={title} guard={guard} reader={reader} />
      )}
    </div>
  );
}

/** A version handed back whole: its folder as a zip (app/api/artifacts/[pageId]/[version]), for anyone who reads the page. */
export function DownloadFolder({ pageId, version }: { pageId: string; version: number }) {
  return (
    <a className={buttonClass({ size: "sm" })} href={`/api/artifacts/${pageId}/${version}`} download>
      <DownloadIcon size={14} />
      <span>Download</span>
    </a>
  );
}
