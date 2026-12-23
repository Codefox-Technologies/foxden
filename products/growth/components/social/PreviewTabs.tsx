"use client";

import { useState } from "react";
import { Segmented } from "@/packages/brand/react/Filter";
import { NetworkMark } from "@/components/moments/NetworkMarks";
import type { FacePreview } from "@/lib/social/calendar-faces";
import { companyFaceName, PostPreview } from "./PostPreview";

export function PreviewTabs({ previews, pictures, logos }: {
  previews: readonly (FacePreview & { whose?: "company" | "mine" | "someone" })[];
  /** By image id. */
  pictures: Readonly<Record<string, string | null>>;
  logos?: { company: string | null; me: string | null };
}) {
  const [shown, setShown] = useState(previews[0]?.accountId ?? "");
  const p = previews.find((x) => x.accountId === shown) ?? previews[0];
  if (!p) return null;
  return (
    <div className="growth-preview-tabs">
      {previews.length > 1 ? (
        // One name a tab, and a strip that scrolls inside its frame when the post goes to more networks than
        // fit.
        <div className="growth-preview-tabs-strip">
          <Segmented
            label="Account"
            size="sm"
            value={p.accountId}
            onValueChange={setShown}
            options={previews.map((x) => ({ value: x.accountId, label: x.networkLabel, icon: <NetworkMark channel={x.network} size="sm" named={x.networkLabel} /> }))}
          />
        </div>
      ) : null}
      <PostPreview
        rendition={p.rendition}
        account={{ network: p.network, handle: p.handle, displayName: p.displayName, practice: p.practice, whose: p.whose, networkLabel: p.networkLabel }}
        pictureSrc={(id) => pictures[id] ?? null}
        logo={p.whose && p.whose !== "company" ? (logos?.me ?? null) : (logos?.company ?? null)}
        companyFace={companyFaceName(previews)}
        comment={p.rendition.comment ?? null}
      />
    </div>
  );
}
