import type { CSSProperties, ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { env } from "@/lib/config/env";
import { suiteMetadata } from "@/packages/brand/react/suite-head";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import "./globals.css";

const sora = localFont({
  src: "./fonts/Sora.ttf",
  variable: "--font-sora",
  weight: "100 800",
  display: "swap",
});
const sourceSans = localFont({
  src: "./fonts/SourceSans3.ttf",
  variable: "--font-source-sans",
  weight: "200 900",
  display: "swap",
});
const fragmentMono = localFont({
  src: "./fonts/FragmentMono.ttf",
  variable: "--font-fragment-mono",
  weight: "400",
  display: "swap",
});

// The three OFL script faces the signature field's Type tab offers. The ids
// are @codefox/shared/signature's; the widget reads each through a
// --pf-script-<id> variable and falls back to a generic cursive stack when a
// host page ships no face of its own. preload is off: they render only inside
// a signature field.
const caveat = localFont({ src: "./fonts/script/Caveat-Regular.ttf", display: "swap", preload: false });
const dancingScript = localFont({ src: "./fonts/script/DancingScript-Regular.ttf", display: "swap", preload: false });
const greatVibes = localFont({ src: "./fonts/script/GreatVibes-Regular.ttf", display: "swap", preload: false });

// One title shape for the whole suite: "<page> · <product>". Pages carry the
// page half only. Respondent-facing pages are the exception — see the
// `absolute` in app/f/[key]/page.tsx.
export function generateMetadata(): Metadata {
  return suiteMetadata({ name: "Pampas Forms", description: "Forms you build, send and collect on your own server.", origin: env().BASE_URL });
}

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // data-product names the species whose v9 tokens resolve; data-den="v9"
    // turns the canon on. It is light only and Pampas' only look, so it is set
    // on the server and never removed.
    <html
      lang="en"
      data-product="pampas"
      data-den="v9"
      className={`${sora.variable} ${sourceSans.variable} ${fragmentMono.variable}`}
      style={{
        "--pf-script-caveat": caveat.style.fontFamily,
        "--pf-script-dancing-script": dancingScript.style.fontFamily,
        "--pf-script-great-vibes": greatVibes.style.fontFamily,
      } as CSSProperties}
    >
      <body>
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
