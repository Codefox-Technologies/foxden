"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { askerOf, ReleaseCard } from "@/components/review/ReleaseCard";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import "@/components/pages/pages.css";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface GuideAskView {
  askedBy: { name: string; agent: boolean } | null;
  askedAt: string;
  note: string | null;
}

/** It takes no requests until a person turns it on, bound to the guide as this page drew it. */
export function GuideSwitchedOff({ ask, decide, hasFile, turnOn, sendBack, reasonMax }: { ask: GuideAskView | null; decide: boolean; hasFile: boolean; turnOn: () => Promise<ActionState>; sendBack: Run | null; reasonMax: number }) {
  return (
    <ReleaseCard
      {...(ask ? askerOf(ask) : {})}
      asks={ask ? "turn this guide on" : undefined}
      title={ask ? undefined : "Switched off"}
      release={
        decide
          ? {
              says: RELEASE_SAYS.guideOn(hasFile),
              release: { shape: "bare", act: turnOn },
              failWords: "Not turned on",
              sendBack: ask && sendBack ? { shape: "form", act: sendBack, fields: {} } : null,
              reasonMax,
              stays: "The guide stays switched off.",
            }
          : null
      }
    >
      <p className="growth-muted">{ask ? "It takes no requests until a person turns it on. Read it below first: its file, its words and what it asks." : "Nobody has asked to turn it on. It takes no requests until a person turns it on here."}</p>
    </ReleaseCard>
  );
}

export interface HeldGuideChangeView extends GuideAskView {
  parts: Array<{ label: string; now: string; asked: string }>;
}

/**
 * A person releases it as asked (bound to what this card drew) or sends it back; until then the guide
 * stays as it is.
 */
export function HeldGuideChange({ change, decide, release, sendBack, reasonMax }: { change: HeldGuideChangeView; decide: boolean; release: Run; sendBack: Run; reasonMax: number }) {
  return (
    <ReleaseCard
      {...askerOf(change)}
      asks="change what visitors read and get"
      release={decide ? { says: RELEASE_SAYS.guideChange, release: { shape: "form", act: release, fields: {} }, sendBack: { shape: "form", act: sendBack, fields: {} }, reasonMax, stays: "The guide stays as it is." } : null}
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
              </Td>
              <Td label="As asked">
                <span className="growth-break">{p.asked}</span>
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </ReleaseCard>
  );
}
