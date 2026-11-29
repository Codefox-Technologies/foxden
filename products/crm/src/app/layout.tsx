import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { suiteMetadata } from "@brand/react/suite-head";
import { NextIntlClientProvider } from "next-intl";
import { businessTimeZone } from "@/config/env";
import { db } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";
import { displayDateFormat } from "@/common/date-format";
import { getLocale, getMessages } from "next-intl/server";
import { ConfirmProvider } from "@brand/react/Dialog";
import { ThemeSync } from "@brand/react/use-theme";
import { themeConfig, themeScript } from "@/lib/theme";
import { weekStartDay } from "@/common/week-start";
import "./globals.css";

// Fleet type stack, self-hosted from @codefox/brand (packages/brand) through
// the committed symlink — the fonts travel with the brand package (OFL), so
// there is no build-time Google fetch and one source of truth for the faces.
const sora = localFont({
  src: "../../packages/brand/scripts/fonts/Sora.ttf",
  variable: "--font-sora",
  weight: "100 800",
  display: "swap",
});
const sourceSans = localFont({
  src: "../../packages/brand/scripts/fonts/SourceSans3.ttf",
  variable: "--font-source-sans",
  weight: "200 900",
  display: "swap",
});
const fragmentMono = localFont({
  src: "../../packages/brand/scripts/fonts/FragmentMono.ttf",
  variable: "--font-fragment-mono",
  weight: "400",
  display: "swap",
});

// Internal tool: every page stays out of search indexes. Fennec has no origin variable of its own, so
// the card's image is absolute only where the suite names Fennec's host (FENNEC_ORIGIN or CODEFOX_APEX).
export const metadata: Metadata = suiteMetadata({
  name: "Fennec",
  description: "Fennec relationship OS for your team",
  origin: originFor("fennec", process.env),
  indexed: false,
});

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// Every page reads the instance's settings below, so none can be built ahead of time. Without this,
// `next build` tried each one against a database an image build does not have: 2.8 minutes of every deploy.
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [locale, messages, dateFormat] = await Promise.all([
    getLocale(),
    getMessages(),
    // A settings row must never take a page down: a failed read keeps the format this server has.
    getSettings(db).then((settings) => settings.dateFormat, () => displayDateFormat()),
  ]);

  return (
    // `data-tz` is how the browser learns this instance's zone: `process.env`
    // is server-only, so without it every client-rendered date would format in
    // the UTC fallback. Read back by `displayTimeZone()`. `data-date-format`
    // is the same for the `date_format` setting, read back by `displayDateFormat()`,
    // and `data-week-start` for `business_week_start`, read back by `weekStartDay()`.
    // `data-product` names the species whose den canon v9 tokens resolve; `data-den` is the
    // pre-paint script's to set (light only), so the server never renders it. `data-den-rail`
    // keeps the suite's dark v9 rail in both themes.
    <html
      suppressHydrationWarning
      data-product="fennec"
      data-den-rail="v9"
      lang={locale}
      data-tz={businessTimeZone()}
      data-date-format={dateFormat}
      data-week-start={weekStartDay()}
      className={`${sora.variable} ${sourceSans.variable} ${fragmentMono.variable}`}
    >
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body>
        <ThemeSync {...themeConfig} />
        <NextIntlClientProvider locale={locale} messages={messages}>
          <ConfirmProvider>{children}</ConfirmProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
