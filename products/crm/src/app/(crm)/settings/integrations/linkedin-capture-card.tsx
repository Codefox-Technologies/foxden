"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";

/**
 * The "Send to Fennec" bookmarklet. Drag it to the bookmarks bar; on any LinkedIn
 * profile, clicking it opens this CRM's capture page with the profile URL + the
 * scraped name. Session-authenticated on landing, so no token lives in the bookmark.
 *
 * React 19 sanitizes `javascript:` hrefs to null, so we set the href directly on
 * the DOM node after mount (and target the current origin, so it's correct in prod
 * and locally alike).
 *
 * Offered whether or not Lusha is configured: capture creates the lead from the
 * scraped profile, and only the enrichment on top needs a key.
 */
export function LinkedinCaptureCard({ lushaEnabled }: { lushaEnabled: boolean }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const t = useTranslations("leads.capture");

  useEffect(() => {
    const origin = window.location.origin;
    const bookmarklet =
      "javascript:(function(){var h=document.querySelector('h1');" +
      "var n=h?h.innerText.trim():'';" +
      `window.open('${origin}/leads/capture?url='+encodeURIComponent(location.href)+` +
      "'&name='+encodeURIComponent(n),'_blank');})();";
    ref.current?.setAttribute("href", bookmarklet);
  }, []);

  return (
    <div className="py-4 pl-11 last:pb-0">
      <p className="text-sm font-semibold text-foreground">One-click capture from LinkedIn</p>
      <p className="mt-1 text-xs text-muted-foreground">{lushaEnabled ? t("cardBodyEnriched") : t("cardBody")}</p>
      <a
        ref={ref}
        href="#"
        draggable
        onClick={(e) => e.preventDefault()}
        className="mt-3 inline-flex cursor-grab items-center gap-1.5 rounded-lg border border-border bg-secondary px-3 py-1.5 text-sm font-medium text-secondary-foreground active:cursor-grabbing"
      >
        ↗ Send to Fennec
      </a>
      <p className="mt-2 text-xs text-muted-foreground/70">
        Then open a LinkedIn profile and click the bookmark; a capture page opens where you confirm.
      </p>
    </div>
  );
}
