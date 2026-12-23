import type { Metadata, Viewport } from "next";
// Montserrat is the lockup face only and lives inside the shipped SVGs: never load it as a webfont.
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

// The identity comes from runtime env and the image is prebuilt, so every page must render per request, or it
// ships with the name the release build saw.
export const dynamic = "force-dynamic";

/**
 * The install's identity with the caller's org overrides on top. No session gets the install identity, not an
 * error.
 */
async function identityForRequest() {
  const ctx = await getSessionCtx().catch(() => null);
  return orgBrand(ctx?.orgId);
}

export async function generateMetadata(): Promise<Metadata> {
  const b = await identityForRequest();
  // A data-URL mark (an uploaded logo) carries its own type; a path does not.
  const markType = b.mark.startsWith("data:")
    ? b.mark.slice(5, b.mark.indexOf(";"))
    : b.mark.endsWith(".svg")
      ? "image/svg+xml"
      : undefined;
  return {
    // Pages carry the page half only; the product half is this tenant's name, never a hard-coded "Arctic".
    title: {
      default: defaultTabTitle(b.name, { playground: playgroundOn() }),
      template: `%s · ${b.name}`,
    },
    description: `${b.name} sends a notetaker bot into your Google Meet, Zoom, or Teams calls: it joins, records, and turns the conversation into structured notes.${b.byline ? ` Powered by ${b.byline.replace(/^by\s+/i, "")}.` : ""}`,
    icons: {
      icon: [
        // A copy of @codefox/brand assets/den/v9/arctic.svg: regenerate it from the brand package, never edit here.
        { url: b.mark, type: markType },
        // Only while the mark is ours: beside somebody else's logo it is a second icon with our fox in it, and the
        // browser picks which to show.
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
  // One per scheme, matching --brand-den-ground-dark and --brand-den-ground-light.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FAF8F5" },
    { media: "(prefers-color-scheme: dark)", color: "#15130E" },
  ],
};

// Applies the persisted theme before paint to avoid a flash. The den canon (`data-den="v9"`) is light only, so
// dark leaves the attribute off. The script comes from the same config as the theme hook (lib/theme.ts).

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const ctx = await getSessionCtx().catch(() => null);
  const identity = await orgBrand(ctx?.orgId);
  // The playground's notice, and whether this viewer is one of its operators. Null on every other box.
  const settings = playgroundSettings();
  const playground: PlaygroundClient | null = settings
    ? {
        notice: playgroundNotice(settings),
        maxMeetingMinutes: settings.maxMeetingMinutes,
        operator: Boolean(ctx) && !installWideRefusal(ctx!),
      }
    : null;
  const face = ctx ? await accountFace({ email: ctx.email }) : null;
  const settingsHomes = { inAdmin: settingsInAdmin(), serverUrl: serverSetupUrl() };

  return (
    // "recall" is Arctic's legacy id. data-den is the pre-paint script's to set, so the server renders the dark
    // default without it.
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
