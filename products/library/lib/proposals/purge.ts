/**
 * A purge (design §5.3) and proposals: called by the write path's `purgeProposals` seam
 * (lib/write/seams.ts) in the purge's transaction. Every proposal's text and note, and every change's base
 * and proposed markdown, holding the purged text has each spelling of it replaced. What a change shows has
 * changed, so its hash, its fingerprints and its preview are made again from what is left: a reviewer who
 * looked before the purge is asked to look again.
 */
import { and, eq } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { proposalChanges, proposals } from "@/lib/db/schema";
import type { PurgeTarget } from "@/lib/write/seams";
import { blocksOf } from "@/lib/write/merge";
import { versionText } from "@/lib/write/versions";
import { changeHash, previewOf } from "./changes";
import { notifyProposals } from "./live";
import { printOf } from "./place";

export async function purgeProposalText(tx: Tx, target: PurgeTarget): Promise<void> {
  const forms = target.spellings.filter(Boolean);
  if (forms.length === 0) return;
  const purge = (text: string | null) => (text === null ? null : forms.reduce((t, f) => t.split(f).join(target.replacement), text));
  const held = (text: string | null) => text !== null && forms.some((f) => text.includes(f));
  const rows = await tx.select().from(proposals).where(and(eq(proposals.organisationId, target.organisationId), eq(proposals.pageId, target.pageId)));
  let changed = false;
  for (const p of rows) {
    if (held(p.markdown) || held(p.note)) {
      await tx.update(proposals).set({ markdown: purge(p.markdown), note: purge(p.note) }).where(eq(proposals.id, p.id));
      changed = true;
    }
    const changes = await tx.select().from(proposalChanges).where(eq(proposalChanges.proposalId, p.id));
    // The base the fingerprints come from, as the purge has left it (the version's text is purged first).
    const base = changes.some((c) => held(c.baseMarkdown) || held(c.proposedMarkdown)) ? blocksOf((await versionText(tx, target.pageId, p.baseVersion)) ?? "") : [];
    for (const c of changes) {
      if (!held(c.baseMarkdown) && !held(c.proposedMarkdown)) continue;
      const sides = { baseFrom: c.baseFrom, baseTo: c.baseTo, baseMarkdown: purge(c.baseMarkdown) ?? "", proposedMarkdown: purge(c.proposedMarkdown) ?? "" };
      const text = (md: string) => blocksOf(md).map((b) => b.textContent).join("\n\n");
      await tx
        .update(proposalChanges)
        .set({
          baseMarkdown: purge(c.baseMarkdown),
          proposedMarkdown: purge(c.proposedMarkdown),
          hash: changeHash(sides),
          prints: base.slice(c.baseFrom, c.baseTo).map(printOf),
          beforePrint: c.baseFrom > 0 && base[c.baseFrom - 1] ? printOf(base[c.baseFrom - 1]!) : c.beforePrint,
          afterPrint: base[c.baseTo] ? printOf(base[c.baseTo]!) : c.afterPrint,
          preview: previewOf(text(sides.baseMarkdown), text(sides.proposedMarkdown)),
        })
        .where(and(eq(proposalChanges.proposalId, p.id), eq(proposalChanges.number, c.number)));
      changed = true;
    }
  }
  if (changed) await notifyProposals(tx, target.pageId);
}
