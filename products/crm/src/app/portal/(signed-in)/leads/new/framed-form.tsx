"use client";

import { useEffect, useState } from "react";
import { Skeleton } from "@brand/react/Skeleton";
import { cx } from "@/components/ui";

/**
 * The Pampas form, with something to look at while it arrives.
 *
 * A refused frame cannot be detected from here. The browser loads its own
 * error document into the frame and fires `load` exactly as it would for the
 * real form, we do not control the framed origin's script, and reading into a
 * cross-origin frame is what the same-origin policy exists to stop. So this
 * does not try: the skeleton covers the wait, and a quiet line under the frame
 * always offers the form in a tab of its own. On a working form nobody needs
 * it; on a refused one (this site missing from the form's Allowed origins) it
 * is the way through. It used to wait ten seconds for a `load` that a refused
 * frame fires at once, so the note never showed where it was needed, and its
 * words were for whoever configures the form rather than for the partner.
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
  /** The link's own words — "Open it in a new tab." */
  openInNewTab: string;
}) {
  const [loaded, setLoaded] = useState(false);
  // The frame is drawn once this component is live, not in the server HTML.
  // Served with it, a form that arrived before the page hydrated fired its
  // `load` while nobody was listening, and the skeleton covered a working form
  // for good. Drawn after mount, its load always comes to a listener.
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
            /* `allow-same-origin` keeps the framed page on PAMPAS' origin — without
               it the form gets an opaque origin and cannot reach its own API at
               all. It is cross-origin to this page either way, so it buys the frame
               nothing here.

               `allow-top-navigation-by-user-activation` is what lets the form's
               own redirect-on-submit carry the whole window to the receipt rather
               than drawing it inside the frame. That is the better receipt, and it
               also means the page that lands back on THIS origin is never a
               same-origin document inside a sandbox that allows scripts. */
            sandbox="allow-scripts allow-forms allow-same-origin allow-top-navigation-by-user-activation"
            referrerPolicy="no-referrer"
          />
        ) : null}
        {loaded ? null : (
          <div className="absolute inset-0 grid place-items-center px-6">
            {/* Shaped like the form under it, so nothing jumps when it lands. */}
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
