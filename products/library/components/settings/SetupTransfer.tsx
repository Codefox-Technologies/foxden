"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { toast } from "@/packages/brand/react/Toaster";
import { DownloadIcon, UploadIcon } from "@/components/icons";
import { StateChip, type State } from "@/components/StateChip";
import type { SetupChange, SetupPart, SetupResult } from "@/lib/setup/apply";
import { applySetupAction, previewSetupAction } from "@/app/(app)/settings/setup-actions";
import { orToast } from "./saved";
import { describeChange, foldAdded, type SetupDoc } from "./setup-words";
import styles from "./SetupTransfer.module.css";

const PART_WORDS: Record<SetupPart, string> = {
  spaceTypes: "Space types",
  spaces: "Spaces",
  templates: "Templates",
  roomPresets: "Room types",
  brand: "Brand",
  ask: "Ask",
  search: "Search",
  notices: "Notification defaults",
  suiteLinks: "Links to other products",
  fennec: "Fennec",
  brain: "The brain",
};

const KIND: Record<SetupChange["kind"], { words: string; state: State }> = {
  added: { words: "Added", state: "success" },
  changed: { words: "Changed", state: "info" },
  restored: { words: "Restored", state: "success" },
  archived: { words: "Archived", state: "attention" },
  kept: { words: "Kept as it is", state: "quiet" },
  skipped: { words: "Needs a person", state: "attention" },
};

/** Settings, Setup file: the company's configuration as one file, downloaded. */
export function DownloadSetup() {
  return (
    <a className={buttonClass({ variant: "primary" })} href="/api/setup" download>
      <DownloadIcon />
      Download
    </a>
  );
}

/**
 * Settings, Setup file (lib/setup/): apply a setup file. Choosing one always shows the preview first
 * (a dry run: what it adds, changes, archives, keeps and why), and nothing changes until Apply. The preview says each
 * change in the screens' words, with what it is now and what the file makes it (./setup-words.ts): "now" is this
 * install's own setup, read as Download gives it. `brainNames` are the brain's parts by name.
 */
export function ApplySetup({ brainNames = {} }: { brainNames?: Record<string, string> }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const [file, setFile] = useState<{ name: string; text: string; then: SetupDoc | null; now: SetupDoc | null } | null>(null);
  const [shown, setShown] = useState<SetupResult | null>(null);

  const read = (picked: File) =>
    start(() =>
      orToast("That file was not read", async () => {
        if (input.current) input.current.value = "";
        const text = await picked.text();
        const res = await previewSetupAction(text);
        if (!res.result) return void toast("That file was not applied", { tone: "danger", description: res.error });
        // The values the preview names: the file's (it parsed, so it is JSON) and this install's own, as Download gives it.
        const now = await fetch("/api/setup", { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<SetupDoc>) : null)).catch(() => null);
        setFile({ name: picked.name, text, then: JSON.parse(text) as SetupDoc, now });
        setShown(res.result);
      }),
    );

  const apply = () =>
    start(() =>
      orToast("Nothing was changed", async () => {
        if (!file) return;
        const res = await applySetupAction(file.text);
        if (!res.result) return void toast("Nothing was changed", { tone: "danger", description: res.error });
        setShown(res.result);
        router.refresh();
        toast(`Applied ${file.name}`, { tone: "success" });
      }),
    );

  const close = () => (setShown(null), setFile(null));
  // A new row is one change, whatever else the run set on it (./setup-words.ts, foldAdded).
  const changing = shown ? foldAdded(shown.changes).filter((c) => c.kind !== "kept" && c.kind !== "skipped").length : 0;

  return (
    <>
      <Button onClick={() => input.current?.click()} loading={pending && !shown} leading={<UploadIcon />}>
        Choose a file
      </Button>
      <input
        ref={input}
        type="file"
        accept="application/json,.json"
        hidden
        aria-label="Apply a setup"
        onChange={(event) => {
          const picked = event.currentTarget.files?.[0];
          if (picked) read(picked);
        }}
      />
      <Dialog open={!!shown} onOpenChange={(open) => (open ? undefined : close())}>
        <DialogContent closeLabel="Close" size="lg">
          <DialogTitle>{shown?.dryRun === false ? "Applied" : "What this setup would change"}</DialogTitle>
          <DialogDescription>
            {shown?.dryRun === false
              ? `${file?.name ?? "The file"} is applied. Each change is recorded.`
              : shown?.changes.length
                ? `Read from ${file?.name ?? "the file"}. Nothing has changed yet. Nothing is ever deleted.`
                : `${file?.name ?? "The file"} is how Vulpes is set up already: there is nothing to change.`}
          </DialogDescription>
          {shown && <Changes result={shown} now={file?.now ?? null} then={file?.then ?? null} brainNames={brainNames} />}
          <DialogFooter>
            {shown?.dryRun === false ? (
              <Button variant="primary" onClick={close}>
                Done
              </Button>
            ) : (
              <>
                <Button variant="ghost" onClick={close} disabled={pending}>
                  Cancel
                </Button>
                <Button variant="primary" onClick={apply} loading={pending} disabled={changing === 0}>
                  {changing === 1 ? "Apply 1 change" : `Apply ${changing} changes`}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The changes, a block per part, each row its kind, what it is and what differs (now, then after); then the warnings. */
function Changes({ result, now, then, brainNames }: { result: SetupResult; now: SetupDoc | null; then: SetupDoc | null; brainNames: Record<string, string> }) {
  const parts = Object.keys(result.summary) as SetupPart[];
  const changes = foldAdded(result.changes);
  return (
    <div className={styles.changes}>
      {parts.map((part) => (
        <section key={part} aria-label={PART_WORDS[part]}>
          <h3 className="lib-group-label">{PART_WORDS[part]}</h3>
          <ul>
            {changes
              .filter((c) => c.part === part)
              .map((c, i) => {
                const line = describeChange(c, now, then, brainNames);
                return (
                  <li key={`${c.key}-${c.kind}-${i}`} className={styles.change}>
                    <StateChip state={KIND[c.kind].state}>{KIND[c.kind].words}</StateChip>
                    <strong>{line.what}</strong>
                    {line.diffs.map((d) => (
                      <span key={d.label} className="fx-hint">
                        {d.label}: {d.from} to {d.to}
                      </span>
                    ))}
                    {line.note && <span className="fx-hint">{line.note}</span>}
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
      {result.warnings.length > 0 && (
        <ul role="status" className={styles.warnings}>
          {result.warnings.map((w) => (
            <li key={w} className="fx-hint">
              {w}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
