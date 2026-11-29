"use client";

import { useActionState, useStatusToast } from "@/components/toasts";
import { useTranslations } from "next-intl";
import { RefreshCw } from "lucide-react";
import { formatDateTime } from "@/components/ui";
import { RecordCard } from "@/components/record/parts";
import { CompanyMark } from "@/components/company-mark";
import { companyLogo } from "@/modules/brand-kit/logo";
import type { BrandKit } from "@/modules/brand-kit/types";
import { type BrandKitState, refreshBrandKitAction } from "../actions";
import { buttonClass } from "@brand/react/controls";

/**
 * The company's scraped visual identity — logo, palette, fonts — with a free
 * Refresh (re-scrape) button. This is the human-readable face of the same data
 * Arctic pulls over MCP (get_company_brand_kit) to co-brand meetings.
 */
export function BrandKitCard({
  companyId,
  kit,
  scrapedAt,
  autoScrape,
}: {
  companyId: string;
  kit: BrandKit | null;
  scrapedAt: string | null;
  /** brand_kit_auto_scrape: whether the kit fills by itself when the company gets a website. */
  autoScrape: boolean;
}) {
  const action = refreshBrandKitAction.bind(null, companyId);
  const [state, formAction, pending] = useActionState<BrandKitState, FormData>(action, {});
  const tt = useTranslations("common.toast");
  useStatusToast(state, tt("brandKitFailed"));
  const logoSrc = kit ? companyLogo(kit) : null;
  const logoFromUrl = kit?.logo.mark ? kit.logo.markUrl : kit?.logo.hotlink && logoSrc === kit.logo.hotlink ? kit.logo.hotlink : null;
  const logoFrom = logoFromUrl ? new URL(logoFromUrl).hostname : null;

  return (
    <RecordCard
      id="brand-kit"
      title="Brand kit"
      head={
        <form action={formAction}>
          <button type="submit" disabled={pending} className={buttonClass({ size: "sm" })}>
            <RefreshCw className="size-3.5" aria-hidden />
            {pending ? "Scraping…" : kit ? "Refresh" : "Scrape now"}
          </button>
        </form>
      }
    >
      <div className="space-y-4 px-5 py-4 text-sm">
        {kit ? (
          <>
            {logoSrc ? (
              <div className="flex items-center gap-3">
                {/* The same tile as everywhere else: a white mark gets the ink surface. */}
                <CompanyMark name={kit.siteName ?? kit.domain} image={logoSrc} size="md" />
                <div className="min-w-0 text-xs text-muted-foreground">
                  {kit.siteName ? <div className="truncate font-medium text-foreground">{kit.siteName}</div> : null}
                  {logoFrom ? <div className="truncate">Logo from {logoFrom}</div> : kit.logo.data ? <div>logo stored inline</div> : <div className="truncate">{kit.logo.url}</div>}
                </div>
              </div>
            ) : null}

            {kit.colors.palette.length > 0 ? (
              <div>
                <div className="mb-1.5 text-xs text-muted-foreground">Palette</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {kit.colors.palette.map((hex) => (
                    <span
                      key={hex}
                      title={`${hex}${hex === kit.colors.primary ? " · primary" : ""}`}
                      className={`h-6 w-6 rounded-md border ${hex === kit.colors.primary ? "ring-2 ring-accent-600 ring-offset-1" : "border-border"}`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
            ) : null}

            {kit.fonts.length > 0 ? (
              <div>
                <div className="mb-0.5 text-xs text-muted-foreground">Fonts</div>
                <div className="text-foreground">{kit.fonts.join(" · ")}</div>
              </div>
            ) : null}

            <p className="text-xs text-muted-foreground">
              Scraped {formatDateTime(scrapedAt)} from {kit.domain}.
            </p>
          </>
        ) : (
          <p className="text-xs text-muted-foreground">
            {autoScrape
              ? "Not scraped yet. The kit (logo, colors, fonts) fills automatically when the company gets a website, or scrape it now."
              : "Not scraped yet. This workspace reads a company's website only when somebody asks; scrape it now for the kit (logo, colors, fonts)."}
          </p>
        )}
      </div>
    </RecordCard>
  );
}
