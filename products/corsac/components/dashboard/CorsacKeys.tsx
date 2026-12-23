"use client";

import { useRouter } from "next/navigation";
import { searchDocumentsAction } from "@/app/(dashboard)/documents/actions";
import { statusChipLabel } from "@/components/dashboard/status";
import type { DocumentStatus } from "@/lib/lifecycle";
import { SuiteKeys, type Destination, type PaletteSource } from "@/packages/brand/react/CommandPalette";

const searchDocuments: PaletteSource = async (term) =>
  (await searchDocumentsAction(term)).map((d) => ({
    id: `doc:${d.id}`,
    group: d.kind === "template" ? "Templates" : "Documents",
    label: d.title,
    hint: d.kind === "template" ? "Template" : statusChipLabel(d.status as DocumentStatus),
    href: `/documents/${d.id}`,
    // The server matched it by title or by a recipient's name or address: the palette's own ranking must keep it.
    search: [term],
  }));

export default function CorsacKeys({ destinations, hidePages, onHelp }: {
  destinations: readonly Destination[];
  hidePages?: readonly string[];
  onHelp?: () => void;
}) {
  const router = useRouter();
  return (
    <SuiteKeys
      app="corsac"
      destinations={destinations}
      commands={[
        {
          id: "document:new",
          group: "Actions",
          label: "New document",
          search: ["create upload send sign"],
          href: "/documents?new=1",
        },
      ]}
      sources={[searchDocuments]}
      groups={["Actions", "Documents", "Templates"]}
      recentKey="corsac:palette-recent"
      navigate={(href) => router.push(href)}
      hidePages={hidePages}
      onHelp={onHelp}
    />
  );
}
