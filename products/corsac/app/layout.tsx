import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import localFont from "next/font/local";
import { env } from "@/lib/config/env";
import { suiteMetadata } from "@/packages/brand/react/suite-head";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import "./globals.css";

// Self-hosted from packages/brand: no build-time Google fetch.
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

// generateMetadata, not a static object: metadataBase needs BASE_URL, which env() must read inside a function.
// viewport-fit=cover makes env(safe-area-inset-*) real on notched phones, which the ceremony CSS relies on.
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
      // Every rule from den-v9.css and the kit is scoped under :root[data-den="v9"]; data-product picks whose tokens
      // resolve.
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
