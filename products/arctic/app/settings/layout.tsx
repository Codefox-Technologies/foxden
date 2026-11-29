"use client";
import { usePathname } from "next/navigation";
import { ArcticLockup } from "@/components/Logo";
import { RailShell } from "@/components/RailShell";
import { findSection } from "@/components/settings/sections";

/**
 * Settings shell.
 *
 * The rail is the app's navigation, and the settings sections are its rows
 * (under Settings, beside Meetings, Calendar and People), so this page draws
 * no second nav of its own: a header naming the section, and the section.
 */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const section = findSection(pathname.split("/").pop());

  return (
    <RailShell>
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3 sm:px-6">
        <h1 className="font-display text-base font-semibold text-foreground">
          Settings{section ? <span className="text-muted">{` / ${section.label}`}</span> : null}
        </h1>
        <div className="ml-auto hidden sm:block">
          <ArcticLockup height={16} />
        </div>
      </header>

      {/* `pr` keeps the scrollbar off the cards' right edge. */}
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[720px] px-4 pb-16 pt-6 sm:px-6 md:pt-8">{children}</div>
      </main>
    </RailShell>
  );
}
