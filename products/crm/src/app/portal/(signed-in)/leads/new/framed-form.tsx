"use client";

import { useEffect, useState } from "react";
import { Skeleton } from "@brand/react/Skeleton";
import { cx } from "@/components/ui";

/**
 * A refused frame cannot be detected: the browser fires `load` for its own error document too, and the
 * frame is cross-origin. So the skeleton covers the wait, and a quiet line always offers the form in a tab
 * of its own.
 */
export function FramedForm({
  src,
  title,
  notShowing,
  openInNewTab,
}: {
  src: string;
  title: string;
  /** "Form not showing?" */
  notShowing: string;
  openInNewTab: string;
}) {
  const [loaded, setLoaded] = useState(false);
  // Drawn once this component is live, not in the server HTML: a form that arrived before hydration would
  // fire `load` while nobody was listening.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  return (
    <>
      <div className="relative h-[70svh] min-h-[560px]">
        {mounted ? (
          <iframe
            src={src}
            title={title}
            onLoad={() => setLoaded(true)}
            className={cx(
              "h-full w-full border-0 transition-opacity duration-(--fx-motion)",
              loaded ? "opacity-100" : "opacity-0",
            )}
            /*
             * `allow-same-origin` keeps the framed page on PAMPAS' origin, or it cannot reach its own API; it is
             * cross-origin to this page either way. `allow-top-navigation-by-user-activation` lets the form's redirect
             * carry the whole window to the receipt, never a same-origin document inside a sandbox that allows
             * scripts.
             */
            sandbox="allow-scripts allow-forms allow-same-origin allow-top-navigation-by-user-activation"
            referrerPolicy="no-referrer"
          />
        ) : null}
        {loaded ? null : (
          <div className="absolute inset-0 grid place-items-center px-6">
            <div className="w-full max-w-sm space-y-5" role="status" aria-busy>
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="space-y-2">
                  <Skeleton width={96} height={10} />
                  <Skeleton height={38} />
                </div>
              ))}
              <Skeleton width={128} height={38} />
            </div>
          </div>
        )}
      </div>
      <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground">
        {notShowing}{" "}
        <a href={src} target="_blank" rel="noreferrer" className="font-medium text-[var(--fx-accent-ink)] hover:underline">
          {openInNewTab}
        </a>
      </p>
    </>
  );
}
