import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { suiteMetadata } from "@/packages/brand/react/suite-head";
import "../packages/brand/dist/core.css";
import "../packages/brand/css/den.css";
import "../packages/brand/dist/product-communications.css";
import "../packages/brand/css/ui.css";
import "../packages/brand/css/shell.css";
// The den canon v9 (locked) and the
// den library's kit. Culpeo is the first product to opt in.
//
// Order matters and is the one the chassis documents: the v9 token files, then
// den-v9.css which re-points the --fx-* roles at them, then the kit whose families
// read those roles and nothing else. All of it after what the product imported
// before, so v9 wins over den.css where the two overlap.
//
// Every v9 rule is scoped under :root[data-den="v9"], so the <html> attribute below
// is what actually turns the canon on. Culpeo ships no dark theme, so there is no
// light-only guard to apply here (the canon is light only: canon §1, §13).
import "../packages/brand/dist/v9/core.css";
import "../packages/brand/dist/v9/product-communications.css";
import "../packages/brand/css/den-v9.css";
import "../packages/brand/css/kit.css";
import { ConfirmProvider } from "@/packages/brand/react/Dialog";
import "../packages/brand/css/palette.css";
// The bug-report dialog brings its own stylesheet; without it the dialog renders unstyled (every other product that
// draws the button imports this too).
import "../packages/brand/css/bug-report.css";
// The update notice (UpdateBanner, drawn in AppShell) and its look.
import "../packages/brand/css/updates.css";
import "./globals.css";
import "../components/inbox.css";
import "../components/visitor.css";
const sora = localFont({
  src: "../packages/brand/scripts/fonts/Sora.ttf",
  variable: "--font-sora",
  display: "swap",
});
const source = localFont({
  src: "../packages/brand/scripts/fonts/SourceSans3.ttf",
  variable: "--font-source",
  display: "swap",
});
const mono = localFont({
  src: "../packages/brand/scripts/fonts/FragmentMono.ttf",
  variable: "--font-mono",
  display: "swap",
});
// The raw variable, as Library's layout reads it: `config()` validates the whole environment, and
// `next build` prerenders pages with none of it set (the standalone image build).
export function generateMetadata(): Metadata {
  return suiteMetadata({ name: "Culpeo Agent", description: "Your team’s conversations, together.", origin: process.env.BASE_URL || null });
}
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      // data-den turns the canon on: every v9 rule is scoped under
      // :root[data-den="v9"], so the imports above are inert without it.
      // data-product names the species whose tokens resolve — one product here,
      // but the chassis re-resolves the roles on each [data-product] subtree, so
      // naming it keeps a nested foreign-product surface honest.
      data-den="v9"
      data-product="communications"
      className={`${sora.variable} ${source.variable} ${mono.variable}`}
    >
      <body>
        <ConfirmProvider>{children}</ConfirmProvider>
      </body>
    </html>
  );
}
