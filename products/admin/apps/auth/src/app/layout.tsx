import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { ConfirmProvider } from "@brand/react/Dialog";
import { ThemeSync } from "@brand/react/use-theme";
import { themeConfig, themeScript } from "@/lib/theme";
import "./globals.css";

// Self-hosted from @codefox/brand through the symlink, so the build fetches nothing from Google. Montserrat is
// outlined inside the lockup SVGs and is deliberately never loaded here.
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

/** `noindex, nofollow`: this console lists the company's people and must never appear in a search result. */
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
    // The pre-paint script sets the theme class, so the server never renders it.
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
