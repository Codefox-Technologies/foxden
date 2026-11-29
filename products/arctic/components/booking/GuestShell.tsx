import { themePrePaintScript } from "@brand/react/theme-script";
import { Byline } from "@/components/Logo";
import { splitByline } from "@/lib/brand";
import { orgBrand } from "@/lib/org-brand";
import { themeConfig } from "@/lib/theme";

/**
 * A guest has no account and so no stored theme: the app's own unset default
 * (dark) would hand a visitor on a light device a dark page. Here the device
 * decides, and a person who did choose a theme in this install still gets it.
 */
const guestTheme = themePrePaintScript({ ...themeConfig, fallback: "system" });

/**
 * The frame of every page a guest sees (the booking link, its cancel page):
 * the workspace's own logo and name (its branding, lib/org-brand.ts), then
 * the page, centred, then the install's attribution under the page's right
 * corner. No sidebar, no session; the workspace is the one the link belongs
 * to, never the install's.
 *
 * The attribution is the install's byline, the same device the sidebar wears,
 * so an install that set BRAND_BYLINE=none shows none here either. Only the
 * shipped "by Codefox" links to codefox.ai: a byline an operator wrote
 * themselves is theirs, and sending its readers to Codefox would be wrong.
 */
export async function GuestShell({
  orgId,
  narrow = false,
  children,
}: {
  orgId: string;
  /** A page that is one short column (the cancel page): the logo and the attribution keep to its edges. */
  narrow?: boolean;
  children: React.ReactNode;
}) {
  const identity = await orgBrand(orgId);
  return (
    // globals.css locks the body because the app shell scrolls its own panes; this page has no shell.
    <div className="flex h-dvh flex-col overflow-y-auto text-foreground">
      <script dangerouslySetInnerHTML={{ __html: guestTheme }} />
      <div className={`m-auto flex w-full flex-col gap-4 px-4 py-8 ${narrow ? "max-w-xl" : "max-w-5xl"}`}>
        <header className="flex items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL or a static mark; nothing to optimise */}
          <img src={identity.mark} alt="" className="h-6 w-6" />
          <span className="font-display font-semibold">{identity.name}</span>
        </header>
        {children}
        {identity.byline && (
          <footer className="flex justify-end">
            {splitByline(identity.byline).orange ? (
              <a href="https://codefox.ai" target="_blank" rel="noreferrer" aria-label="By Codefox, opens codefox.ai in a new tab">
                <Byline />
              </a>
            ) : (
              <Byline />
            )}
          </footer>
        )}
      </div>
    </div>
  );
}
