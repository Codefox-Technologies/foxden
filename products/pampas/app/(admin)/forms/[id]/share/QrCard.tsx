"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { buttonClass } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { toast } from "@/packages/brand/react/Toaster";

/** The link's QR code and its PNG download: a settings row's control on Share. */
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
