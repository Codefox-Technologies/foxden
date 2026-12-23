"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { askerOf, ReleaseCard } from "@/components/review/ReleaseCard";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import "@/components/pages/pages.css";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

export interface HeldChangeView {
  askedBy: { name: string; agent: boolean } | null;
  askedAt: string;
  note: string | null;
  parts: Array<{ label: string; now: string; asked: string }>;
}

/**
 * A person releases it as asked (bound to what this card drew) or sends it back; until then the form
 * stays as it is.
 */
export function HeldFormChange({ change, decide, release, sendBack, reasonMax }: { change: HeldChangeView; decide: boolean; release: Run; sendBack: Run; reasonMax: number }) {
  return (
    <ReleaseCard
      {...askerOf(change)}
      asks="change what visitors read"
      release={decide ? { says: RELEASE_SAYS.formChange, release: { shape: "form", act: release, fields: {} }, sendBack: { shape: "form", act: sendBack, fields: {} }, reasonMax, stays: "The form stays as it is." } : null}
    >
          <Table caption="The change asked for" stack>
            <THead>
              <Tr>
                <Th>Part</Th>
                <Th>Visitors read now</Th>
                <Th>As asked</Th>
              </Tr>
            </THead>
            <TBody>
              {change.parts.map((p) => (
                <Tr key={p.label}>
                  <Td label="Part">{p.label}</Td>
                  <Td label="Visitors read now">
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
