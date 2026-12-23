import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { suiteMetadata } from "@/packages/brand/react/suite-head";
import { HEAD } from "@/lib/brand/head";
import "./globals.css";

// The fleet type stack, self-hosted from packages/brand through the committed symlink, as in Corsac:
// no build-time Google fetch, and no reliance on a face the reader happens to have installed.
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

// The card's image must be absolute, on the app's host even for a room. BASE_URL is read bare, not through
// env(): the image build prerenders /_not-found with no environment at all.
export function generateMetadata(): Metadata {
  return suiteMetadata({ ...HEAD, origin: process.env.BASE_URL || null, iconSet: true });
}

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-GB" data-den="v9" className={`${sora.variable} ${sourceSans.variable} ${fragmentMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
