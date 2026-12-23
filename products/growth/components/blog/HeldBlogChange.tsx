"use client";

import type { ActionState } from "@codefox/shared/http/action.ts";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { askerOf, ReleaseCard } from "@/components/review/ReleaseCard";
import { BLOG_LIMITS } from "@/lib/blog/words";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import type { HeldRow } from "./held-rows";
import "@/components/pages/pages.css";

type Run = (prev: ActionState, form: FormData) => Promise<ActionState>;

/**
 * A person releases it as asked (bound to what this card drew) or sends it back; until then the blog
 * stays as it is.
 */
export function HeldBlogChange({
  change,
  decide,
  release,
  sendBack,
}: {
  change: { about: string; askedBy: { name: string; agent: boolean } | null; askedAt: string; note: string | null; rows: readonly HeldRow[] };
  decide: boolean;
  release: Run;
  sendBack: Run;
}) {
  return (
    <ReleaseCard
      {...askerOf(change)}
      asks={`change ${change.about}`}
      release={decide ? { says: RELEASE_SAYS.blogChange, release: { shape: "form", act: release, fields: {} }, sendBack: { shape: "form", act: sendBack, fields: {} }, reasonMax: BLOG_LIMITS.reason, stays: "The blog stays as it is." } : null}
    >
          <Table caption="The change asked for" stack>
            <THead>
              <Tr>
                <Th>Part</Th>
                <Th>Readers see now</Th>
                <Th>As asked</Th>
              </Tr>
            </THead>
            <TBody>
              {change.rows.map((p) => (
                <Tr key={p.label}>
                  <Td label="Part">{p.label}</Td>
                  <Td label="Readers see now">
                    <span className="growth-break">{p.now}</span>
                  </Td>
                  <Td label="As asked">
                    <span className={p.changed ? "growth-break" : "growth-break growth-muted"}>{p.changed ? p.asked : "No change"}</span>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
    </ReleaseCard>
  );
}
