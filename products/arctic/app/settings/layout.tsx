"use client";
import { usePathname } from "next/navigation";
import { RailShell } from "@/components/RailShell";
import { findSection } from "@/components/settings/sections";

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const section = findSection(pathname.split("/").pop());

  return (
    <RailShell>
      <header className="shrink-0 border-b border-border px-4 py-3 sm:px-6">
        <h1 className="font-display text-base font-semibold text-foreground">
          Settings{section ? <span className="text-muted">{` / ${section.label}`}</span> : null}
        </h1>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[720px] px-4 pb-16 pt-6 sm:px-6 md:pt-8">{children}</div>
      </main>
    </RailShell>
  );
}
