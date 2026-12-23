import { theme } from "@/components/shell/theme";
import { themePrePaintScript } from "@/packages/brand/react/theme-script";
import { ThemeSync } from "@/packages/brand/react/use-theme";
import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import { PRODUCT_NAME } from "@/lib/product";
import "./globals.css";

// The files come through the committed symlink to packages/brand; app/sechura-tokens.css sets the ramp.
const sora = localFont({ src: "../packages/brand/scripts/fonts/Sora.ttf", variable: "--font-sora", weight: "100 800", display: "swap" });
const sourceSans = localFont({ src: "../packages/brand/scripts/fonts/SourceSans3.ttf", variable: "--font-source-sans", weight: "200 900", display: "swap" });
const fragmentMono = localFont({ src: "../packages/brand/scripts/fonts/FragmentMono.ttf", variable: "--font-fragment-mono", weight: "400", display: "swap" });

export const metadata: Metadata = { icons: { apple: "/brand/sechura-192.png" }, title: { default: PRODUCT_NAME, template: `%s · ${PRODUCT_NAME}` } };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-GB" data-product="sechura" data-den-rail="v9" className={`${sora.variable} ${sourceSans.variable} ${fragmentMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themePrePaintScript(theme) }} />
      </head>
      <body>
        <ThemeSync {...theme} />
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
