"use client";

import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { RowActions } from "@/packages/brand/react/RowActions";
import { StateMark } from "@/components/moments/StateMark";
import { PAGE_TEST_WORDS, type PageState } from "@/lib/pages/words";
import { pageStateMark } from "./states";
import "./pages.css";

export interface PageCard {
  id: string;
  name: string;
  /** Null while it has never been live. */
  address: string | null;
  state: PageState;
  /** For a page that was live and is not now. */
  takenDownAt?: string | null;
  updatedAt: string;
  /** The live version, or the draft, as a visitor gets it. */
  html: string;
  /** The last seven days; null for a page never published. */
  figures?: { views: number; signups: number } | null;
  /** Archiving ends a running A/B test, said before the press. */
  testRunning?: boolean;
  /** Drawn behind the preview until it has loaded. */
  poster?: string | null;
  /** Drawn behind the preview of a page with no picture until it has loaded. */
  heading?: string | null;
}

export function PageCards({
  pages,
  archived,
  actions,
}: {
  pages: readonly PageCard[];
  archived: boolean;
  actions: { duplicate: (id: string) => Promise<ActionState>; archive: (id: string) => Promise<ActionState>; restore: (id: string) => Promise<ActionState> };
}) {
  return (
    <ul className="growth-page-cards" aria-label={archived ? "Archived pages" : "Pages"}>
      {pages.map((p) => {
        // Any person who can use Growth decides a page's ask, and only a person opens this list.
        const mark = pageStateMark(p.state, true, p.takenDownAt ?? null);
        return (
          <li key={p.id} className="growth-page-card" data-state={p.state}>
            <NextLink href={`/pages/${p.id}`} className="growth-page-card-look" aria-label={`Open ${p.name}`} tabIndex={-1}>
              {p.poster ? null : (
                <span className="growth-page-card-words-poster" aria-hidden="true">
                  {p.heading || p.name}
                </span>
              )}
              <PreviewFrame html={p.html} title={`${p.name}, as a visitor sees it`} scale={0.3} height={210} className={p.poster ? "growth-preview-poster" : "growth-preview-clear"} style={p.poster ? { backgroundImage: `url(${JSON.stringify(p.poster)})` } : undefined} />
            </NextLink>
            <div className="growth-page-card-words">
              <div className="growth-template-head">
                <NextLink href={`/pages/${p.id}`} className="growth-template-name">
                  {p.name}
                </NextLink>
                <RowActions
                  label={`Actions for ${p.name}`}
                  actions={[
                    { label: "Edit", icon: <Icon name="pen-line" />, href: `/pages/${p.id}/edit`, hidden: archived },
                    { label: "Open", icon: <Icon name="arrow-right" />, href: `/pages/${p.id}`, hidden: !archived },
                    { label: "Duplicate", icon: <Icon name="copy" />, run: () => actions.duplicate(p.id), done: "Duplicated. This is the copy." },
                    { label: "Bring it back", icon: <Icon name="archive-restore" />, run: () => actions.restore(p.id), done: `${p.name} is back, as a draft.`, hidden: !archived },
                    {
                      label: "Archive",
                      icon: <Icon name="archive" />,
                      run: () => actions.archive(p.id),
                      done: `${p.name} is archived.`,
                      tone: "danger",
                      confirm: {
                        title: `Archive ${p.name}?`,
                        message: `${p.state === "draft" ? "It leaves this list and stays under Archived, where you can bring it back." : "It comes off the web at once, leaves this list and stays under Archived, where you can bring it back as a draft."}${p.testRunning ? ` ${PAGE_TEST_WORDS.endsWithIt}` : ""}`,
                        confirmLabel: "Archive",
                      },
                      hidden: archived,
                    },
                  ]}
                />
              </div>
              <div className="growth-page-card-facts">
                <StateMark state={mark.state} label={mark.label} since={mark.since} />
                {p.address ? (
                  <span className="growth-muted growth-page-card-address" title={p.address}>
                    <Icon name="globe" size={12} />
                    <span>{p.address.replace(/^https?:\/\//, "")}</span>
                  </span>
                ) : null}
              </div>
              {p.figures && (p.address || p.figures.views || p.figures.signups) ? (
                <span className="growth-page-card-figures" title="In the last 7 days">
                  <span>
                    <b>{p.figures.views.toLocaleString("en-GB")}</b> {p.figures.views === 1 ? "view" : "views"}
                  </span>
                  <span>
                    <b>{p.figures.signups.toLocaleString("en-GB")}</b> {p.figures.signups === 1 ? "sign-up" : "sign-ups"}
                  </span>
                </span>
              ) : null}
              <span className="growth-muted growth-page-card-changed">
                Changed <LocalTime at={p.updatedAt} format="relative" />
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
