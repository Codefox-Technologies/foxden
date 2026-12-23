"use client";
import type { KnowledgeVersion } from "@/lib/client/types";
import { Tabs } from "@/packages/brand/react/Tabs";
import { Dot, type DotTone } from "@/packages/brand/react/Marks";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { publicationState, versionTone, type VersionTone } from "./SourceList";

const short: Record<string, string> = {
  "Available for replies": "Live",
  "Pending effective date": "Scheduled",
};

const DOT: Record<VersionTone, DotTone> = {
  live: "success",
  staff: "info",
  scheduled: "attention",
  draft: "neutral",
  withdrawn: "urgent",
  past: "neutral",
};

export function VersionTimeline({
  versions,
  selected,
  onSelect,
  older,
  loadingOlder,
  loadOlder,
}: {
  versions: KnowledgeVersion[];
  selected: string | undefined;
  onSelect: (id: string) => void;
  older: boolean;
  loadingOlder: boolean;
  loadOlder: () => void;
}) {
  const ordered = [...versions].sort((a, b) => a.number - b.number);
  return (
    <Tabs
      className="version-strip"
      label="Versions"
      size="sm"
      value={selected}
      onValueChange={onSelect}
      items={ordered.map((version) => {
        const state = publicationState(version);
        return {
          value: version.id,
          icon: <Dot tone={DOT[versionTone(version)]} size="sm" />,
          // Read aloud as "Version 2, Scheduled": the strip's "v2" and the
          // state ran together into one word ("v2Scheduled") for a screen reader.
          label: (
            <>
              <span className="fx-sr-only">Version {version.number}, </span>
              <span aria-hidden="true">v{version.number}</span>
              <span className="version-state">{short[state] ?? state}</span>
            </>
          ),
        };
      })}
      lead={
        older ? (
          <Button
            type="button"
            size="xs"
            loading={loadingOlder}
            loadingLabel="Loading…"
            leading={<Icon name="history" size={14} />}
            onClick={loadOlder}
          >
            Older
          </Button>
        ) : undefined
      }
    />
  );
}
