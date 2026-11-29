import type { Metadata, Viewport } from "next";
// Fleet type stack (brand ruling): Sora display, Source Sans 3 body,
// Fragment Mono metadata/code — self-hosted via @fontsource. Fragment Mono
// ships a single 400 weight. Montserrat is the lockup face only and lives
// inside the shipped SVGs — never loaded as a webfont.
import "@fontsource-variable/sora";
import "@fontsource-variable/source-sans-3";
import "@fontsource/fragment-mono";
import "./globals.css";
import { Providers, type PlaygroundClient } from "@/components/Providers";
import { playgroundNotice, playgroundOn, playgroundSettings } from "@/lib/playground";
import { defaultTabTitle } from "@/lib/playground-copy";
import { installWideRefusal } from "@/lib/playground-limits";
import { DEFAULT_BRAND } from "@/lib/brand";
import { getSessionCtx } from "@/lib/auth";
import { orgBrand } from "@/lib/org-brand";
import { accountFace } from "@/lib/people-profile";
import { serverSetupUrl, settingsInAdmin } from "@/lib/in-admin";
import { themeScript } from "@/lib/theme";
import { withBasePath } from "@codefox/shared/http/base-path";

// The brand identity comes from runtime env, and the deploy pulls a PREBUILT
// image — so every page under this layout must render per request. Left
// static, /signin and /settings would ship with whatever name the release
// build saw (i.e. always "Arctic"), no matter what the box sets.
export const dynamic = "force-dynamic";

/**
 * The identity for THIS request's tenant: env, with the caller's org overrides
 * on top (lib/org-brand.ts). Resolved by both `generateMetadata` and the
 * layout body, which Next runs separately for the same request — one SQLite
 * read each, and no session is the pre-sign-in shell, which correctly gets the
 * install identity rather than an error.
 */
async function identityForRequest() {
  const ctx = await getSessionCtx().catch(() => null);
  return orgBrand(ctx?.orgId);
}

// A function, not a constant, for the same reason: read per request.
export async function generateMetadata(): Promise<Metadata> {
  const b = await identityForRequest();
  // Data-URL marks (a tenant's uploaded logo) carry their own type; a path
  // does not, so it is read off the extension as before.
  const markType = b.mark.startsWith("data:")
    ? b.mark.slice(5, b.mark.indexOf(";"))
    : b.mark.endsWith(".svg")
      ? "image/svg+xml"
      : undefined;
  return {
    // One title shape for the whole suite: "<page> · <product>". Pages carry
    // the page half only, and the product half is this tenant's name — a
    // white-labelled install must not stamp "Arctic" on anybody's tab.
    title: {
      // No "AI" in the title where AI is off: the playground (lib/playground-copy.ts).
      default: defaultTabTitle(b.name, { playground: playgroundOn() }),
      template: `%s · ${b.name}`,
    },
    description: `${b.name} sends a notetaker bot into your Google Meet, Zoom, or Teams calls: it joins, records, and turns the conversation into structured notes.${b.byline ? ` Powered by ${b.byline.replace(/^by\s+/i, "")}.` : ""}`,
    icons: {
      icon: [
        // The Arctic species head: copy of @codefox/brand assets/den/v9/arctic.svg.
        // Regenerate from the brand package; never edit here. BRAND_MARK_URL,
        // or a tenant's uploaded logo, replaces it wholesale.
        { url: b.mark, type: markType },
        // Raster fallback, generated from the same head SVG — and ONLY while
        // the mark is still ours. Left in place under someone else's logo it
        // is a second, competing icon with our fox in it, and which of the two
        // a browser picks is not ours to decide.
        ...(b.mark === DEFAULT_BRAND.mark
          ? [{ url: withBasePath("/favicon.png"), type: "image/png", sizes: "128x128" }]
          : []),
      ],
    },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // A light-mode user landed on a dark status bar / PWA chrome because the
  // colour was hard-coded to the dark ground. Emit one per scheme so the
  // browser picks the one that matches the user's active theme.
  //   Dark:  --brand-den-ground-dark
  //   Light: --brand-den-ground-light
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FAF8F5" },
    { media: "(prefers-color-scheme: dark)", color: "#15130E" },
  ],
};

// Apply the persisted theme before paint to avoid a flash. Defaults to dark.
// Light also turns den canon v9 on (`data-den="v9"`, which every v9 rule is
// scoped under); the canon is light only, so dark leaves the attribute off
// and keeps today's look. The script is generated from the same config the
// shared theme hook runs on (lib/theme.ts).

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The whole identity is per-org on a multi-tenant install (lib/org-brand.ts),
  // so it is resolved here — once, per request — and handed to the provider.
  // Every surface already reads it through `useBrand()`, so the tenant's name,
  // logo and attribution follow without a single call site changing.
  const ctx = await getSessionCtx().catch(() => null);
  const identity = await orgBrand(ctx?.orgId);
  // The Foxden playground (lib/playground.ts): its notice, and whether this
  // viewer is one of its operators. Null on every other box.
  const settings = playgroundSettings();
  const playground: PlaygroundClient | null = settings
    ? {
        notice: playgroundNotice(settings),
        maxMeetingMinutes: settings.maxMeetingMinutes,
        operator: Boolean(ctx) && !installWideRefusal(ctx!),
      }
    : null;
  // The rail's account block: Admin's name and photo for this person, and its profile page (lib/people-profile.ts).
  const face = ctx ? await accountFace({ email: ctx.email }) : null;
  // Where the settings Codefox Admin manages live, for the rail's settings menu (lib/in-admin.ts).
  const settingsHomes = { inAdmin: settingsInAdmin(), serverUrl: serverSetupUrl() };

  return (
    // data-product names the species whose v9 tokens resolve (Arctic's
    // legacy id is "recall"). data-den is the pre-paint script's to set, so
    // the server renders the dark default without it. data-den-rail keeps the
    // dark v9 rail in both themes (the canon itself is light only).
    <html lang="en" className="dark" data-product="recall" data-den-rail="v9" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body suppressHydrationWarning>
        <Providers brand={identity} playground={playground} accountFace={face} settingsHomes={settingsHomes}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
