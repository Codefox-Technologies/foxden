"use client";

import NextLink from "next/link";
import { useState } from "react";
import { answerOf, refused } from "@/components/shell/answers";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { Alert } from "@/packages/brand/react/Notice";
import { errorMessage } from "@/packages/brand/react/Toaster";
import type { GuideBlock } from "@/lib/pages/document";
import type { GuideView } from "@/lib/guides/views";
import { GUIDE_COPY, GUIDE_LIMITS } from "@/lib/guides/words";
import "./guides.css";

export interface GuideBlockPanelProps {
  block: GuideBlock;
  /** Every one not archived, and any the page names that is. */
  guides: readonly GuideView[];
  set: (patch: Partial<GuideBlock>, key?: string) => void;
  /** Absent where nothing is saved. */
  onMakeGuide?: (name: string) => Promise<{ guide?: GuideView; error?: string }>;
  onGuideFiled?: (id: string) => Promise<void>;
  guideHref: (id: string) => string;
}

function aboutLine(g: GuideView): string {
  const way = g.delivery === "both" ? "By email, and a download at once on the page." : "By email.";
  const box = g.topicBox ? ` Offers ${g.topicBox.topics.join(", ") || "its newsletter"} as a separate box.` : " No newsletter box.";
  return `${way}${box}`;
}

/** The guide's words are the guide's own and are changed on its page, never here. */
export function GuideBlockPanel({ block: b, guides, set, onMakeGuide, onGuideFiled, guideHref }: GuideBlockPanelProps) {
  const guide = guides.find((g) => g.id === b.guideId);
  const [making, setMaking] = useState(false);
  return (
    <>
      <section className="growth-ins-sec" aria-label="The guide">
        <Field label="The guide" required hint="Its words, fields, newsletter box and delivery are the guide's own: change them on the guide's page.">
          <Select value={b.guideId} onChange={(event) => set({ guideId: event.target.value })}>
            <option value="">Choose a guide</option>
            {guides.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title || "A guide with no title"}
                {g.state === "open" ? "" : g.state === "archived" ? " (archived)" : " (takes no requests yet)"}
              </option>
            ))}
            {b.guideId && !guide ? <option value={b.guideId}>A guide that is not there any more</option> : null}
          </Select>
        </Field>
        {guide ? (
          <div className="growth-stack-tight">
            <span className="growth-muted">{aboutLine(guide)}</span>
            <Link asChild>
              <NextLink href={guideHref(guide.id)}>Change the guide</NextLink>
            </Link>
          </div>
        ) : null}
        {guide && guide.state !== "open" ? (
          <Alert tone="warning">
            {guide.state === "archived" ? "This guide is archived: the page says it is no longer offered, and cannot go live with it." : "This guide takes no requests yet (it is switched off, has no file, or cannot be emailed now): the page cannot go live with it."}
          </Alert>
        ) : null}
        {onMakeGuide ? (
          <Button type="button" size="sm" className="growth-guide-make" onClick={() => setMaking(true)}>
            <Icon name="plus" />
            Make a guide
          </Button>
        ) : (
          <Alert tone="info">In the prototype nothing is saved, so no new guide is made here.</Alert>
        )}
      </section>
      <section className="growth-ins-sec" aria-label="Look">
        <Field label="Look">
          <Segmented label="Guide look" size="sm" value={b.style} onValueChange={(v) => set({ style: v as "card" | "plain" })} options={[{ value: "card", label: "A card" }, { value: "plain", label: "Plain" }]} />
        </Field>
        <Switch label="Show the cover" checked={b.showCover} onCheckedChange={(on) => set({ showCover: on })} />
      </section>
      {onMakeGuide ? <MakeGuide open={making} onOpenChange={setMaking} make={onMakeGuide} filed={onGuideFiled} onMade={(id) => set({ guideId: id })} /> : null}
    </>
  );
}

/** By name; the server reads the bytes, whatever is picked. */
const ACCEPT = ".pdf,.epub,.docx,.xlsx,.pptx";

function MakeGuide({
  open,
  onOpenChange,
  make,
  filed,
  onMade,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  make: (name: string) => Promise<{ guide?: GuideView; error?: string }>;
  filed?: (id: string) => Promise<void>;
  onMade: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [made, setMade] = useState<GuideView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [file, setFile] = useState<string | null>(null);

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setName("");
      setMade(null);
      setError(undefined);
      setFile(null);
    }
  };
  const makeIt = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const done = await answerOf(make(name.trim()));
      if (done.guide) {
        setMade(done.guide);
        onMade(done.guide.id);
      } else setError(refused(done, "The guide could not be made. Try again."));
    } finally {
      setBusy(false);
    }
  };
  const upload = async (files: File[]) => {
    const picked = files[0];
    if (!picked || !made) return;
    setBusy(true);
    setError(undefined);
    try {
      const form = new FormData();
      form.append("file", picked);
      const res = await fetch(`/api/guides/${made.id}/file`, { method: "POST", body: form, credentials: "same-origin" });
      const body = (await res.json().catch(() => ({}))) as { error?: string; file?: { name: string; size: string } };
      if (!res.ok || !body.file) {
        setError(refused(body, "The file could not be uploaded. Try again."));
        return;
      }
      setFile(`${body.file.name} (${body.file.size})`);
      await filed?.(made.id);
    } catch (err) {
      setError(refused({ error: errorMessage(err) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>Make a guide</DialogTitle>
        <DialogDescription>{made ? "Now its file: people get it by email when they give their address." : "Name it, then give it its file. This block offers it at once."}</DialogDescription>
        <div className="growth-dialog-body growth-stack">
          {!made ? (
            <form
              className="growth-stack"
              onSubmit={(event) => {
                event.preventDefault();
                void makeIt();
              }}
            >
              <Field label="Name" required hint="Its title too, until you change it on the guide's page.">
                <Input value={name} maxLength={GUIDE_LIMITS.title} placeholder="The 2027 racking guide" onValueChange={setName} data-autofocus="" />
              </Field>
              {error ? <Alert tone="danger">{error}</Alert> : null}
              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => close(false)}>
                  Cancel
                </Button>
                <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>
                  Make it
                </Button>
              </DialogFooter>
            </form>
          ) : (
            <>
              {file ? (
                <Alert tone="success">{`${file} is the guide's file.`}</Alert>
              ) : (
                <FileDrop accept={ACCEPT} maxSize={GUIDE_LIMITS.bytes} label="Drop or paste the guide's file here" chooseLabel="Choose a file" uploading={busy} error={error} onFiles={(files) => void upload(files)} />
              )}
              <p className="growth-muted">{GUIDE_COPY.asIs}</p>
              <DialogFooter>
                <Button type="button" variant={file ? "primary" : "secondary"} onClick={() => close(false)}>
                  {file ? "Back to the page" : "Later: back to the page"}
                </Button>
              </DialogFooter>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
