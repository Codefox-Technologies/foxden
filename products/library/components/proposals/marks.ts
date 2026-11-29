/**
 * A live doc's open suggestions drawn in it (design §6.7): each change's passage underlined as a decoration,
 * never as text, with a small card after it saying who suggests what (its short word diff) and the way to
 * its review. Placed by its base passage's fingerprints (lib/proposals/place.ts), as the page reads now, so a
 * passage that moved is still found; one that is gone, or found twice with nothing to tell them apart, is
 * not drawn, and is reported (`onUnplaced`) for the bar to list instead. The proposals are the provider's
 * (`snapshot.proposals`, which the collab service sends). Made once with the provider, as the editor's
 * extensions are.
 */
import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { CollabProvider } from "@/lib/collab/client";
import type { LiveChange, LiveProposal } from "@/lib/proposals/live";
import { placeChange, printOf } from "@/lib/proposals/place";
import styles from "./proposals.module.css";

/** A change this copy of the doc cannot place, for the bar to list. */
export interface Unplaced {
  proposalId: string;
  proposer: string;
  number: number;
}

export interface MarkOptions {
  pageId: string;
  /** Called when the set of changes that cannot be placed changes. */
  onUnplaced?: (unplaced: Unplaced[]) => void;
}

export const reviewHref = (pageId: string, proposalId: string) => `/p/${pageId}/proposals/${proposalId}`;

/** The doc's top-level blocks as fingerprints, empty paragraphs left out as the codec leaves them out, with where each starts. */
function printsOf(doc: Node): { prints: string[]; starts: number[]; end: number } {
  const prints: string[] = [];
  const starts: number[] = [];
  doc.forEach((node, offset) => {
    if (node.type.name === "paragraph" && node.childCount === 0) return;
    prints.push(printOf(node));
    starts.push(offset);
  });
  return { prints, starts, end: doc.content.size };
}

/** The card after a passage: who suggests, the short word diff, and the way to review it. Text only, never HTML. */
function card(pageId: string, proposal: LiveProposal, change: LiveChange): HTMLElement {
  const wrap = document.createElement("div");
  wrap.contentEditable = "false";
  wrap.className = styles.widget!;
  const details = document.createElement("details");
  details.className = styles.suggestion!;
  const summary = document.createElement("summary");
  summary.textContent = `${proposal.proposer} suggests a change`;
  const preview = document.createElement("p");
  preview.className = styles.preview!;
  for (const op of change.preview) {
    const el = document.createElement(op.op === "added" ? "ins" : op.op === "removed" ? "del" : "span");
    el.textContent = op.text;
    preview.append(el);
  }
  const link = document.createElement("a");
  link.href = reviewHref(pageId, proposal.id);
  link.textContent = "Review the suggestion";
  details.append(summary, preview, link);
  wrap.append(details);
  return wrap;
}

const key = new PluginKey("librarySuggestions");

export function proposalMarks(provider: CollabProvider, opts: MarkOptions): Extension {
  return Extension.create({
    name: "librarySuggestions",
    addProseMirrorPlugins() {
      let reported = "[]";
      const report = (unplaced: Unplaced[]) => {
        const said = JSON.stringify(unplaced);
        if (said === reported) return;
        reported = said;
        queueMicrotask(() => opts.onUnplaced?.(unplaced));
      };
      return [
        new Plugin({
          key,
          view(view) {
            // The list changes inside other transactions (an update being applied), so the redraw is its own.
            let drawn = provider.snapshot.proposals;
            const unsubscribe = provider.subscribe(() => {
              if (provider.snapshot.proposals === drawn) return;
              drawn = provider.snapshot.proposals;
              queueMicrotask(() => {
                if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, true));
              });
            });
            return { destroy: unsubscribe };
          },
          props: {
            decorations(state) {
              const proposals = provider.snapshot.proposals;
              if (proposals.length === 0) {
                report([]);
                return null;
              }
              const { prints, starts, end } = printsOf(state.doc);
              const at = (i: number) => (i < starts.length ? starts[i]! : end);
              const marks: Decoration[] = [];
              const unplaced: Unplaced[] = [];
              for (const proposal of proposals) {
                for (const change of proposal.changes) {
                  const placed = placeChange(prints, change);
                  if (!placed) {
                    unplaced.push({ proposalId: proposal.id, proposer: proposal.proposer, number: change.number });
                    continue;
                  }
                  for (let i = placed.from; i < placed.to; i++) {
                    marks.push(Decoration.node(at(i), at(i) + state.doc.nodeAt(at(i))!.nodeSize, { class: styles.suggested!, "data-suggestion": proposal.id }));
                  }
                  marks.push(
                    Decoration.widget(at(placed.to), () => card(opts.pageId, proposal, change), {
                      key: `suggestion-${proposal.id}-${change.number}`,
                      side: -1,
                      stopEvent: () => true,
                      ignoreSelection: true,
                    }),
                  );
                }
              }
              report(unplaced);
              return DecorationSet.create(state.doc, marks);
            },
          },
        }),
      ];
    },
  });
}
