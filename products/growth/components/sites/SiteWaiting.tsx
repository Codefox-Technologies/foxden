"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { type GuideAskView } from "@/components/guides/GuideWaiting";
import { askerOf, ReleaseCard } from "@/components/review/ReleaseCard";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { HOLD_WHO } from "@/lib/outward/words";
import { HEAD } from "@/lib/brand/head";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export type SiteAskView = GuideAskView;

/** Turn it on is a manager's, bound to the site as this page drew it; Send back is any person's. */
export function SiteSwitchedOff({ ask, manage, decide, turnOn, sendBack, reasonMax }: { ask: SiteAskView; manage: boolean; decide: boolean; turnOn: () => Promise<ActionState>; sendBack: Run; reasonMax: number }) {
  return (
    <ReleaseCard
      {...askerOf(ask)}
      asks="turn this site on"
      release={
        decide
          ? {
              says: RELEASE_SAYS.siteOn,
              blocked: manage ? null : `${HOLD_WHO.managersRelease}.`,
              release: { shape: "bare", act: turnOn },
              failWords: "Not turned on",
              sendBack: { shape: "form", act: sendBack, fields: {} },
              reasonMax,
              stays: "The site stays switched off.",
            }
          : null
      }
    >
      <p className="growth-muted">{`Your website shows nothing from it until a person who can manage ${HEAD.place} turns it on. Read it below first: its addresses and what it shows.`}</p>
    </ReleaseCard>
  );
}

export interface HeldSiteChangeView extends SiteAskView {
  /** Every field the release is bound to (`siteReleaseRows`): what changes first, then what stays. */
  parts: Array<{ label: string; now: string; asked: string; changed: boolean; picture?: { now: string; asked: string } }>;
}

/** The release is bound to what this card drew; a change to where the site answers is a manager's. */
export function HeldSiteChange({ change, decide, mayRelease, popupOn, release, sendBack, reasonMax }: { change: HeldSiteChangeView; decide: boolean; mayRelease: boolean; popupOn: boolean; release: Run; sendBack: Run; reasonMax: number }) {
  return (
    <ReleaseCard
      {...askerOf(change)}
      asks="change this site"
      release={
        decide
          ? {
              says: RELEASE_SAYS.siteChange(popupOn),
              blocked: mayRelease ? null : `${HOLD_WHO.managersRelease}: it changes where the site answers.`,
              release: { shape: "form", act: release, fields: {} },
              sendBack: { shape: "form", act: sendBack, fields: {} },
              reasonMax,
              stays: "The site stays as it is.",
            }
          : null
      }
    >
          <Table caption="The change asked for" stack>
            <THead>
              <Tr>
                <Th>Part</Th>
                <Th>Now</Th>
                <Th>As asked</Th>
              </Tr>
            </THead>
            <TBody>
              {change.parts.map((p) => (
                <Tr key={p.label}>
                  <Td label="Part">{p.label}</Td>
                  <Td label="Now">
                    <span className="growth-break">{p.now}</span>
                    {p.picture?.now ? <img className="growth-release-picture" src={p.picture.now} alt="" /> : null}
                  </Td>
                  <Td label="As asked">
                    <span className={p.changed ? "growth-break" : "growth-break growth-muted"}>{p.changed ? p.asked : "No change"}</span>
                    {p.changed && p.picture?.asked ? <img className="growth-release-picture" src={p.picture.asked} alt="" /> : null}
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
    </ReleaseCard>
  );
}
