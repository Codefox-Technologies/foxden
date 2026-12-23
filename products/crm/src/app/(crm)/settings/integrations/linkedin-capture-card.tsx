"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";

/**
 * Session-authenticated on landing, so no token lives in the bookmark. React 19 sanitizes `javascript:`
 * hrefs to null, so the href is set on the DOM node after mount. Offered without Lusha too: capture
 * creates the lead, and only the enrichment needs a key.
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
