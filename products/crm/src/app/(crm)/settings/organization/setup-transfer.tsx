"use client";

import { useRef, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Download, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@brand/react/Dialog";
import { toast } from "@brand/react/toast-store";
import { Badge, Button } from "@/components/ui";
import type { SetupChange, SetupResult } from "@/modules/setup/service";
import { applySetupAction, exportSetupAction, previewSetupAction } from "./actions";

const KIND_TONE: Record<SetupChange["kind"], "good" | "accent" | "warning" | "neutral" | "serious"> = {
  added: "good",
  renamed: "accent",
  changed: "accent",
  restored: "good",
  archived: "warning",
  kept: "serious",
};

/**
 * "Download this setup" and "Apply a setup" (the configuration plan's Day 5,
 * PLAT-09). Applying always shows the preview first: what the file adds,
 * renames, archives and changes, part by part, and what it cannot archive
 * because it is in use. Nothing changes until "Apply".
 */
export function SetupTransfer() {
  const t = useTranslations("settings.organization.setup");
  const input = useRef<HTMLInputElement>(null);
  const [pending, start] = useTransition();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<SetupResult | null>(null);
  const [applied, setApplied] = useState<SetupResult | null>(null);

  const download = () =>
    start(async () => {
      const res = await exportSetupAction();
      if (!res.file) return void toast(t("downloadFailed"), { tone: "danger", description: res.error });
      const url = URL.createObjectURL(new Blob([res.file], { type: "application/json" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: `fennec-setup-${new Date().toISOString().slice(0, 10)}.json` });
      a.click();
      URL.revokeObjectURL(url);
    });

  const read = (picked: File) =>
    start(async () => {
      const text = await picked.text();
      const res = await previewSetupAction(text);
      if (input.current) input.current.value = "";
      if (!res.result) return void toast(t("readFailed"), { tone: "danger", description: res.error });
      setFile({ name: picked.name, text });
      setApplied(null);
      setPreview(res.result);
    });

  const apply = () =>
    start(async () => {
      if (!file) return;
      const res = await applySetupAction(file.text);
      if (!res.result) return void toast(t("applyFailed"), { tone: "danger", description: res.error });
      setApplied(res.result);
      toast(t("applied", { count: res.result.changes.filter((c) => c.kind !== "kept").length }), { tone: "success" });
    });

  const shown = applied ?? preview;
  const close = () => (setPreview(null), setApplied(null), setFile(null));
  const changing = preview?.changes.filter((c) => c.kind !== "kept").length ?? 0;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" onClick={download} disabled={pending}>
        <Download aria-hidden className="size-4" />
        {t("download")}
      </Button>
      <Button type="button" onClick={() => input.current?.click()} disabled={pending}>
        <Upload aria-hidden className="size-4" />
        {t("apply")}
      </Button>
      <input
        ref={input}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        aria-label={t("apply")}
        onChange={(event) => {
          const picked = event.currentTarget.files?.[0];
          if (picked) read(picked);
        }}
      />
      <Dialog open={!!shown} onOpenChange={(open) => (open ? undefined : close())}>
        <DialogContent closeLabel={t("close")} size="lg">
          <DialogTitle>{applied ? t("appliedTitle") : t("previewTitle")}</DialogTitle>
          <DialogDescription>
            {applied ? t("appliedHint", { file: file?.name ?? "" }) : shown?.changes.length ? t("previewHint", { file: file?.name ?? "" }) : t("nothing", { file: file?.name ?? "" })}
          </DialogDescription>
          {shown ? <Changes result={shown} /> : null}
          {shown?.warnings.length ? (
            // What the file names that this instance has not: left out, and said (smoke test).
            <ul role="status" className="mt-3 space-y-1 rounded-md border border-border border-l-2 border-l-[var(--fx-warn)] px-3 py-2 text-xs">
              {shown.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
          <DialogFooter>
            {applied ? (
              <Button type="button" variant="primary" onClick={close}>
                {t("done")}
              </Button>
            ) : (
              <>
                <Button type="button" variant="ghost" onClick={close} disabled={pending}>
                  {t("cancel")}
                </Button>
                <Button type="button" variant="primary" onClick={apply} loading={pending} disabled={changing === 0}>
                  {t("applyCount", { count: changing })}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The changes, one block per part with its counts, each row its kind, key and what differs. */
function Changes({ result }: { result: SetupResult }) {
  const t = useTranslations("settings.organization.setup");
  const parts = Object.keys(result.summary) as Array<SetupChange["part"]>;
  if (!parts.length) return null;
  return (
    <div className="mt-4 max-h-[55vh] space-y-4 overflow-y-auto pr-1">
      {parts.map((part) => (
        <section key={part}>
          <h4 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {t(`parts.${part}`)}
            {Object.entries(result.summary[part] ?? {}).map(([kind, n]) => (
              <Badge key={kind} tone={KIND_TONE[kind as SetupChange["kind"]]}>
                {t(`kinds.${kind}`)} {n}
              </Badge>
            ))}
          </h4>
          <ul className="mt-1.5 divide-y divide-border/60 rounded-md border border-border/60 text-xs">
            {result.changes
              .filter((c) => c.part === part)
              .map((c) => (
                <li key={`${c.key}-${c.kind}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-1.5">
                  <span className="w-20 shrink-0 font-medium">{t(`kinds.${c.kind}`)}</span>
                  <code className="font-mono break-all">{c.key}</code>
                  {c.detail ? <span className="text-muted-foreground">{c.detail}</span> : null}
                </li>
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
