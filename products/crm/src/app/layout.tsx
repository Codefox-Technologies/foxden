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

// Self-hosted from packages/brand through the committed symlink, so there is no build-time Google fetch.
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

// Every page stays out of search indexes. The card's image is absolute only where the suite names Fennec's
// host (FENNEC_ORIGIN or CODEFOX_APEX).
export const metadata: Metadata = suiteMetadata({
  name: "Fennec",
  description: "Fennec relationship OS for your team",
  origin: originFor("fennec", process.env),
  indexed: false,
});

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// Every page reads the instance's settings below, so none can be built ahead of time: an image build has
// no database.
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [locale, messages, dateFormat] = await Promise.all([
    getLocale(),
    getMessages(),
    // A failed read keeps the format this server has: a settings row must never take a page down.
    getSettings(db).then((settings) => settings.dateFormat, () => displayDateFormat()),
  ]);

  return (
    // The browser has no `process.env`, so it reads these back: `data-tz` (`displayTimeZone()`),
    // `data-date-format` (`displayDateFormat()`), `data-week-start` (`weekStartDay()`). `data-den` is the
    // pre-paint script's to set, so the server never renders it. `data-den-rail` keeps the dark rail in both
    // themes.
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
