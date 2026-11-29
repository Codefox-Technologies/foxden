import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import { env } from "@/lib/config/env";
import { suiteMetadata } from "@/packages/brand/react/suite-head";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import "./globals.css";

// Fleet type stack, self-hosted from @codefox/brand (packages/brand) through
// the committed symlink — the fonts travel with the brand package (OFL), so
// there is no build-time Google fetch and one source of truth for the faces.
const sora = localFont({
  src: "../packages/brand/scripts/fonts/Sora.ttf",
  variable: "--font-sora",
  weight: "100 800",
  display: "swap",
});
const sourceSans = localFont({
  src: "../packages/brand/scripts/fonts/SourceSans3.ttf",
  variable: "--font-source-sans",
  weight: "200 900",
  display: "swap",
});
const fragmentMono = localFont({
  src: "../packages/brand/scripts/fonts/FragmentMono.ttf",
  variable: "--font-fragment-mono",
  weight: "400",
  display: "swap",
});

// generateMetadata (not a static object) because metadataBase needs BASE_URL
// — env() only gets called inside function bodies elsewhere in this app, and
// the Docker build stage sets a placeholder for exactly this read.
// viewport-fit=cover so env(safe-area-inset-*) resolves to real inset values
// on notched phones — the ceremony CSS relies on it for the signing surface.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export function generateMetadata(): Metadata {
  return suiteMetadata({
    name: "Corsac Sign",
    description: "Self-hosted e-signatures: upload a PDF, place fields, and send it to signers for a sealed, verifiable result.",
    origin: env().BASE_URL,
  });
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      // data-den turns canon v9 on: every rule globals.css imports from
      // den-v9.css and the kit is scoped under :root[data-den="v9"].
      // data-product names the species whose v9 tokens resolve.
      data-den="v9"
      data-product="corsac"
      className={`${sora.variable} ${sourceSans.variable} ${fragmentMono.variable}`}
    >
      <body>
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
