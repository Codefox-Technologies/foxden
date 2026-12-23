"use client";

import { useMemo, useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/packages/brand/react/Dialog";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { QrCode } from "@/packages/brand/react/QrCode";
import { RowActions } from "@/packages/brand/react/RowActions";
import { toast } from "@/packages/brand/react/Toaster";
import { qrModules } from "@/lib/links/qr-modules";
import "./pages.css";

export const QR_PRINT = "Print it at least 2 cm wide. The SVG stays sharp at any size.";

export function QrBody({ encodes, label, files }: { encodes: string; label: string; files: string }) {
  const modules = useMemo(() => qrModules(encodes), [encodes]);
  return (
    <div className="growth-qr">
      <QrCode modules={modules} label={label} />
      <div className="growth-stack">
        <div className="growth-actions">
          <a className={buttonClass({ variant: "secondary" })} href={`${files}?format=svg`} download>
            <Icon name="download" />
            Download SVG
          </a>
          <a className={buttonClass({ variant: "secondary" })} href={`${files}?format=png`} download>
            <Icon name="download" />
            Download PNG
          </a>
        </div>
        <p className="growth-muted">{QR_PRINT}</p>
      </div>
    </div>
  );
}

export function QrCard({ encodes, label, files, children }: { encodes: string; label: string; files: string; children?: React.ReactNode }) {
  return (
    <section className="growth-stack">
      <SectionHead title="QR code" />
      <QrBody encodes={encodes} label={label} files={files} />
      {children}
    </section>
  );
}

export function LinkRowActions({
  name,
  shortAddress,
  encodes,
  files,
  live,
  waiting,
  turnOn,
  turnOff,
}: {
  name: string;
  shortAddress: string;
  encodes: string;
  files: string;
  live: boolean;
  waiting: boolean;
  turnOn: () => Promise<ActionState>;
  turnOff: () => Promise<ActionState>;
}) {
  const [open, setOpen] = useState(false);
  const bare = shortAddress.replace(/^https:\/\//, "");
  return (
    <>
      <RowActions
        label={`Actions for ${name}`}
        actions={[
          { label: "QR code", icon: <Icon name="scan-line" />, run: () => setOpen(true) },
          {
            label: "Copy the address",
            icon: <Icon name="copy" />,
            run: async () => {
              await navigator.clipboard.writeText(shortAddress);
              toast(`${bare} copied`, { tone: "success" });
            },
          },
          live
            ? { label: "Turn off", icon: <Icon name="link-2-off" />, tone: "danger" as const, confirm: { title: `Turn off ${name}?`, message: "Anyone who opens it is told it is no longer available, within 30 seconds. You can turn it on again.", confirmLabel: "Turn off", tone: "danger" as const }, run: turnOff, done: `${name} is off` }
            : { label: "Turn on", icon: <Icon name="link-2" />, hidden: waiting, confirm: { title: `Turn on ${name}?`, message: "It sends people on at once, to where it goes now.", confirmLabel: "Turn on", tone: "primary" as const }, run: turnOn, done: `${name} is live` },
        ]}
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm" closeLabel="Close">
          <DialogTitle>{`QR code for ${name}`}</DialogTitle>
          <DialogDescription>{`It opens ${bare}. Openings from it are counted as scans.`}</DialogDescription>
          <QrBody encodes={encodes} label={`QR code for ${bare}`} files={files} />
        </DialogContent>
      </Dialog>
    </>
  );
}
