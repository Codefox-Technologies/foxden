"use client";

import { useState } from "react";
import NextLink from "next/link";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { NetworkMark, type Channel } from "@/components/moments/NetworkMarks";

/** Why this server cannot connect it now rides on the tile. */
export interface ConnectTileView {
  platform: "google" | "meta" | "linkedin" | "microsoft" | "practice";
  label: string;
  how: string;
  unavailable: string | null;
}

const MARK: Record<ConnectTileView["platform"], Channel | null> = { google: "google_ads", meta: "meta_ads", linkedin: "linkedin_ads", microsoft: "microsoft_ads", practice: null };

export function ConnectDialog({ tiles, label = "Connect an account", variant = "primary" }: { tiles: ConnectTileView[]; label?: string; variant?: "primary" | "secondary" }) {
  const [open, setOpen] = useState(false);
  const first = tiles.find((t) => !t.unavailable)?.platform ?? "";
  const [chosen, setChosen] = useState<string>(first);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonClass({ variant })}>
        <Icon name="plus" /> {label}
      </DialogTrigger>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>Connect an ad account</DialogTitle>
        <DialogDescription className="growth-dialog-desc">Choose a platform, then the ad accounts the company linked at Zernio. Audiences, conversions and spend each use the accounts you choose.</DialogDescription>
        <form method="post" action={chosen ? `/api/ads/connect/${chosen}` : undefined} className="growth-stack">
          <RadioCards
            label="Platform"
            name="platform"
            value={chosen}
            onValueChange={setChosen}
            options={tiles.map((t) => ({
              value: t.platform,
              label: t.label,
              description: t.unavailable ?? t.how,
              disabled: t.unavailable !== null,
              icon: MARK[t.platform] ? <NetworkMark channel={MARK[t.platform]!} size="lg" /> : <Icon name="flask-conical" />,
            }))}
          />
          <p className="growth-muted">
            The Zernio key that reaches them is set on{" "}
            <Link asChild>
              <NextLink href="/settings/connections#ads">Settings, Connections</NextLink>
            </Link>
            .
          </p>
          <FormActions>
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!chosen}>
              Continue
            </Button>
          </FormActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
