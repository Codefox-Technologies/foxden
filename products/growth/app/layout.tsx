import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { HEAD } from "@/lib/brand/head";
import { suiteMetadata } from "@/packages/brand/react/suite-head";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import "./globals.css";

// Self-hosted through the committed symlink to packages/brand: no build-time font fetch.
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

// BASE_URL is read bare, not through env(): the image build prerenders with no environment, and a page drawn
// then has no card base. metadataBase makes the card's image absolute.
export function generateMetadata(): Metadata {
  return suiteMetadata({ name: HEAD.fullName, description: HEAD.description, origin: process.env.BASE_URL || null, iconSet: true });
}

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

/** `data-den="v9"` is set on the server and never removed; `data-product` names whose v9 tokens resolve. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-GB" data-product="growth" data-den="v9" className={`${sora.variable} ${sourceSans.variable} ${fragmentMono.variable}`}>
      <body>
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
