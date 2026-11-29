import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { ConfirmProvider } from "@brand/react/Dialog";
import { ThemeSync } from "@brand/react/use-theme";
import { themeConfig, themeScript } from "@/lib/theme";
import "./globals.css";

// Fleet type stack (brand.md §3), self-hosted from @codefox/brand through the
// committed products/admin/packages/brand symlink — the faces travel with the
// brand package (all OFL), so there is no build-time Google fetch and one
// source of truth for the fleet. Fragment Mono ships a single 400 weight.
// Montserrat is the lockup face only: it is already outlined inside the shipped
// lockup SVGs and is deliberately never loaded here.
const sora = localFont({
  src: "../../../../packages/brand/scripts/fonts/Sora.ttf",
  variable: "--font-sora",
  weight: "100 800",
  display: "swap",
});
const sourceSans = localFont({
  src: "../../../../packages/brand/scripts/fonts/SourceSans3.ttf",
  variable: "--font-source-sans",
  weight: "200 900",
  display: "swap",
});
const fragmentMono = localFont({
  src: "../../../../packages/brand/scripts/fonts/FragmentMono.ttf",
  variable: "--font-fragment-mono",
  weight: "400",
  display: "swap",
});

/**
 * Root layout for Foxden Admin.
 *
 * `robots: noindex, nofollow` is not decoration — this console lists every
 * organization Codefox works with and every person inside them. It should never
 * appear in a search result, and the header costs nothing.
 */
export const metadata: Metadata = {
  title: { default: "Foxden Admin", template: "%s · Foxden Admin" },
  description: "Your Foxden products, people and workspace settings",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The theme class is the pre-paint script's to set, before first paint, so the server never renders it.
    <html
      suppressHydrationWarning
      lang="en"
      data-den="v9"
      data-product="management"
      className={`${sora.variable} ${sourceSans.variable} ${fragmentMono.variable}`}
    >
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body className="min-h-dvh text-fg antialiased">
        <ThemeSync {...themeConfig} />
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
