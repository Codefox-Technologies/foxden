"use client";

import { useEffect, useState, useTransition } from "react";
import QRCode from "qrcode";
import { buttonClass } from "@/packages/brand/react/controls";
import { Switch } from "@/packages/brand/react/Choice";
import { SettingsRow } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { isRedirect } from "@/packages/brand/react/toast-store";

type SetOgImage = (enabled: boolean) => Promise<{ error?: string }>;

/** The link's QR code and its PNG download: a settings row's control on Share, the body of a recipient's QR dialog. */
export function QrCard({ url, downloadName }: { url: string; downloadName: string }) {
  const [svg, setSvg] = useState<string>();
  const [png, setPng] = useState<string>();
  const [qrError, setQrError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSvg(undefined);
    setPng(undefined);
    setQrError(false);
    Promise.all([
      QRCode.toString(url, { type: "svg" }),
      QRCode.toDataURL(url, { width: 1024 }),
    ]).then(([nextSvg, nextPng]) => {
      if (cancelled) return;
      setSvg(nextSvg);
      setPng(nextPng);
    }).catch(() => {
      if (!cancelled) setQrError(true);
    });
    return () => { cancelled = true; };
  }, [url]);

  return (
    <div className="grid justify-items-start gap-3">
      {qrError ? (
        <p role="alert" className="fx-settings-hint">The QR code could not be generated.</p>
      ) : svg ? (
        // The code is black on white whatever the theme: a scanner reads contrast, not the den.
        <div
          role="img"
          aria-label={`QR code for ${url}`}
          className="aspect-square w-40 rounded-md border border-border bg-white p-2 [&_svg]:size-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <p role="status" className="fx-settings-hint">Generating QR code…</p>
      )}
      {png ? (
        <a
          href={png}
          download={downloadName}
          className={buttonClass({ size: "sm" })}
          onClick={() => toast("QR code downloaded", { tone: "success", description: downloadName })}
        >
          <Icon name="download" />
          Download PNG
        </a>
      ) : null}
    </div>
  );
}

/** Whether a shared public link unfurls with the form's title and theme. Applies at once. */
export function SocialPreviewRow({ initialEnabled, setOgImage }: { initialEnabled: boolean; setOgImage: SetOgImage }) {
  const [enabled, setEnabled] = useState(initialEnabled);
  const [pending, startTransition] = useTransition();

  function change(next: boolean): void {
    setEnabled(next);
    startTransition(async () => {
      try {
        const result = await setOgImage(next);
        if (!result.error) {
          toast(next ? "Social preview on" : "Social preview off", { tone: "success" });
          return;
        }
        setEnabled(!next);
        toastError("Social preview not saved. It is back as it was.", result.error);
      } catch (err) {
        if (isRedirect(err)) throw err;
        setEnabled(!next);
        toastError("Social preview not saved. It is back as it was.", err);
      }
    });
  }

  return (
    <SettingsRow
      id="share-og-image"
      label="Social preview image"
      hint="Show the form title and theme when its public link is shared."
      control={<Switch checked={enabled} disabled={pending} onCheckedChange={change} />}
    />
  );
}
