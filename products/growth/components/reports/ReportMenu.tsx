"use client";

import NextLink from "next/link";
import { useState, useTransition } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";

/** Edit and Archive are drawn only for its maker, or a manager for an everyone's report. */
export function ReportMenu({
  name,
  openHref,
  editHref,
  archive,
  exportFile,
  label = "More",
}: {
  name: string;
  openHref?: string;
  editHref?: string | null;
  archive?: (() => Promise<ActionState>) | null;
  exportFile?: { href: string; holds: string[]; refused: string | null } | null;
  label?: string;
}) {
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const [exporting, setExporting] = useState(false);
  const act = (run: () => Promise<ActionState>) =>
    start(async () => {
      // A refusal comes back; success moves to another page.
      const done = await answerOf(run(), `${name} is archived.`);
      if (done?.error) toast(done.error, { tone: "danger" });
    });
  return (
    <>
      <Menu>
        <MenuTrigger className={buttonClass(openHref ? { variant: "ghost", size: "sm" } : { variant: "secondary" })} aria-label={openHref ? `${label}: ${name}` : undefined} aria-disabled={pending || undefined} aria-busy={pending || undefined}>
          {openHref ? <Icon name="more" /> : label}
        </MenuTrigger>
        <MenuContent align="end">
          {openHref ? (
            <MenuItem asChild>
              <NextLink href={openHref}>Open</NextLink>
            </MenuItem>
          ) : null}
          {editHref ? (
            <MenuItem asChild>
              <NextLink href={editHref}>Edit</NextLink>
            </MenuItem>
          ) : null}
          {exportFile ? <MenuItem onSelect={() => setExporting(true)}>Export CSV</MenuItem> : null}
          {archive ? (
            <>
              <MenuSeparator />
              <MenuItem
                tone="danger"
                onSelect={async () => {
                  if (await confirm({ title: `Archive ${name}?`, message: "It leaves the list. Nothing it read is touched: a report is a question, not a copy of the rows.", confirmLabel: "Archive" })) act(archive);
                }}
              >
                Archive
              </MenuItem>
            </>
          ) : null}
        </MenuContent>
      </Menu>
      {exportFile ? (
        <Dialog open={exporting} onOpenChange={setExporting}>
          <DialogContent size="md" closeLabel="Close">
            <DialogTitle>Export CSV</DialogTitle>
            <DialogDescription>{`${name}, as this page asks it.`}</DialogDescription>
            {exportFile.refused ? (
              <Alert tone="warning" title="Not yours to export">
                {exportFile.refused}
              </Alert>
            ) : (
              <ul>
                {exportFile.holds.map((h) => (
                  <li key={h}>{h}</li>
                ))}
              </ul>
            )}
            <DialogFooter>
              {exportFile.refused ? null : (
                <a className={buttonClass({ variant: "primary" })} href={exportFile.href} download onClick={() => setExporting(false)}>
                  Download the CSV
                </a>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
