"use client";

import { useState } from "react";
import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { refused } from "@/components/shell/answers";
import { Chip, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { FileDrop } from "@/packages/brand/react/FileDrop";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { toastError } from "@/packages/brand/react/Toaster";
import { figure } from "@/lib/audience/words";
import type { ImportState } from "@/lib/db/schema";
import { IMPORT_STATE } from "./imports/states";

export interface RecentImport {
  id: string;
  name: string;
  state: ImportState;
  at: Date;
  by: string | null;
  cameTo: string;
}

export function ImportList({ maxBytes, maxRows, recent, open: opened, label = "Import", primary = false }: { maxBytes: number; maxRows: number; recent: readonly RecentImport[]; open: boolean; label?: string; primary?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(opened);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const change = (next: boolean) => {
    setOpen(next);
    if (!next && opened) router.replace("/contacts", { scroll: false });
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger className={buttonClass({ variant: primary ? "primary" : "secondary" })}>
        <Icon name="upload" /> {label}
      </DialogTrigger>
      <DialogContent size="md" closeLabel="Close" dismissible={!uploading}>
        <DialogTitle>Import a list</DialogTitle>
        <DialogDescription className="growth-dialog-desc">
          Up to {figure(maxRows)} rows. You check the columns and say where the list came from before anything is imported. A person already here is updated, never added twice.
        </DialogDescription>
        <div className="growth-stack">
          <FileDrop
            name="files"
            multiple
            accept=".csv,.zip,.txt,text/csv,application/zip"
            maxSize={maxBytes}
            label="Drop your CSV files, or Mailchimp's export zip, here"
            chooseLabel="Choose files"
            uploading={uploading}
            error={error}
            onFiles={async (files) => {
              setError(undefined);
              setUploading(true);
              try {
                const body = new FormData();
                for (const f of files) body.append("files", f);
                const res = await fetch("/api/imports", { method: "POST", body });
                const answer = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
                if (!res.ok || !answer.id) {
                  setError(refused(answer, "The files could not be uploaded. Try again."));
                  return;
                }
                router.push(`/contacts/imports/${answer.id}`);
              } catch (err) {
                toastError("The files could not be uploaded", err);
              } finally {
                setUploading(false);
              }
            }}
          />
          {recent.length ? (
            <>
              <SectionHead title="The last lists" />
              <List label="The last lists imported">
                {recent.map((r) => (
                  <ListItem
                    key={r.id}
                    title={r.name}
                    href={`/contacts/imports/${r.id}`}
                    sub={
                      <>
                        {r.cameTo}, <LocalTime at={r.at} format="relative" />
                        {r.by ? ` by ${r.by}` : ""}
                      </>
                    }
                    meta={
                      r.state === "done" ? undefined : (
                        <Chip size="sm" tone={IMPORT_STATE[r.state].tone}>
                          {IMPORT_STATE[r.state].label}
                        </Chip>
                      )
                    }
                  />
                ))}
              </List>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
