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

/* The dot beside a version number is the library's one marker for a tone, in
   the library's own vocabulary — which has no "draft" or "withdrawn", so a
   draft takes the neutral mark and a withdrawn version the urgent one. The
   state's word is beside it either way, because identity never relies on
   colour alone (canon §7.9). */
const DOT: Record<VersionTone, DotTone> = {
  live: "success",
  staff: "info",
  scheduled: "attention",
  draft: "neutral",
  withdrawn: "urgent",
  past: "neutral",
};

/**
 * A source's versions as one strip, oldest on the left, each marked with its
 * state's tone and named by its state's word. The version you are reading
 * carries the den's one marker for "here" — the current tab's bar (canon §6,
 * v9.1) — because this strip is also how you move between versions.
 *
 * It is the library's `Tabs` now, which is what a row of items where exactly
 * one is current has always been: roving focus, Home and End, the overflow
 * scroll with its cut shadows, and the bar that glides to the chosen tab, none
 * of it written here. The "Older" loader sits in the strip's trailing slot,
 * which is the only slot `Tabs` has.
 */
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
