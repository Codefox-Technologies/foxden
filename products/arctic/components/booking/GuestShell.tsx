import { themePrePaintScript } from "@brand/react/theme-script";
import { Byline } from "@/components/Logo";
import { splitByline } from "@/lib/brand";
import { orgBrand } from "@/lib/org-brand";
import { themeConfig } from "@/lib/theme";

/**
 * A guest has no stored theme, so the device decides rather than the app's dark default; somebody who chose a
 * theme here still gets it.
 */
const guestTheme = themePrePaintScript({ ...themeConfig, fallback: "system" });

/**
 * The workspace is the one the link belongs to, never the install's. Only the shipped "by Codefox" links to
 * codefox.ai: a byline an operator wrote is theirs.
 */
export async function GuestShell({
  orgId,
  narrow = false,
  children,
}: {
  orgId: string;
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
