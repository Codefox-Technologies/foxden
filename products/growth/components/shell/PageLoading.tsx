"use client";

import "./page-loading.css";
import "@/components/home/home.css";
import "@/components/campaigns/emails.css";
import "@/components/settings/settings.css";
import "@/components/outbound/outbound.css";
import "@/components/audience/audience.css";
import "@/components/journeys/journeys.css";
import "@/components/studio/studio.css";
import { Activity, Suspense, useEffect, useState, type ReactNode } from "react";
import { useSelectedLayoutSegments } from "next/navigation";
import { HeadBand, TopBar } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Loading, Skeleton, SkeletonCard, SkeletonText, SkeletonTiles } from "@/packages/brand/react/Skeleton";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { SETTINGS_GROUPS } from "@codefox/shared/access/ia.ts";
import { hasDescription, loadingShapeFor, routeOf, type LoadingShape } from "./loading-shapes";
import { bandSeen, PAGE_COLUMN, PageBody, PageHead, rememberedCounts, shapeShown } from "./PageHead";
import { usePageFrame } from "./page-frame";

/** A bar in a line of text: inside a heading or a description, where a block would not be valid. */
const Bar = ({ width, height, phone }: { width: number | string; height: number; /** Drawn on a phone alone, where a line runs to two. */ phone?: boolean }) => (
  // A share of the line (a string) is the bar's own room in the line, which a bar alone in a line would not have.
  <span className="growth-loading-inline" data-phone={phone || undefined} style={typeof width === "string" ? { inlineSize: width } : undefined}>
    <Skeleton width={typeof width === "string" ? "100%" : width} height={height} />
  </span>
);

const times = (n: number) => Array.from({ length: n }, (_, i) => i);

/**
 * A page from the press until it is read: its own head at once (the title, the trail and the section links are known
 * from the address) over the shape its body will take, so neither the title nor the section links move when the page
 * lands. One component for every address; what each one looks like is `./loading-shapes.ts`.
 */
export function PageLoading() {
  const { crumbs, pathname } = usePageFrame();
  useEffect(shapeShown, []);
  const shape = loadingShapeFor(pathname);
  if (shape.head === "editor") return <EditorLoading />;
  // A settings page's name is its menu row's, known from the address too.
  const title = shape.title ?? (shape.shape === "settings" ? crumbs.at(-1)?.label : undefined);
  return (
    <Loading label={typeof title === "string" ? `Opening ${title}` : "Opening the page"}>
      {shape.head !== "none" ? (
        <PageHead
          composition={shape.composition}
          wide={shape.wide}
          counts={rememberedCounts()}
          title={title ?? <Bar width={240} height={22} />}
          description={hasDescription(shape, pathname) ? <Description lines={shape.desc === 2 ? 2 : 1} phone={shape.desc !== 1} /> : undefined}
          band={shape.band && bandSeen(pathname) !== false ? <HeadExtra kind={shape.band} /> : undefined}
          actions={shape.actions ? <span className="growth-loading-actions">{actionWidths(shape).map((width, i) => <Skeleton key={i} width={width} height="var(--fx-control-h)" />)}</span> : undefined}
        />
      ) : null}
      <PageBody wide={shape.wide}>
        <Body shape={shape} />
      </PageBody>
    </Loading>
  );
}

/**
 * The head's description: its line (two where the sentence runs to two in a laptop's column), and one more on a phone
 * unless the sentence is short enough for one there too.
 */
const Description = ({ lines, phone }: { lines: 1 | 2; phone: boolean }) =>
  lines === 2 ? (
    <span className="growth-loading-desc">
      <Skeleton width="92%" height={14} />
      <Skeleton width="48%" height={14} />
    </span>
  ) : (
    <>
      <Bar width={360} height={14} />
      {phone ? <Bar width={220} height={14} phone /> : null}
    </>
  );

/** What a page draws in its head under the description: a plan's goal meter, or a line of words. */
const HeadExtra = ({ kind }: { kind: "meter" | "line" }) =>
  kind === "meter" ? (
    <span className="growth-loading-meter">
      <Skeleton width={370} height={6} pill />
    </span>
  ) : (
    <span className="growth-loading-extra">
      <Skeleton width={84} height={20} pill />
      <Skeleton width={300} height={12} />
      <Bar width={140} height={12} phone />
    </span>
  );

/** The head's buttons: their own widths where the page's are known, else a secondary's and the primary's last. */
const actionWidths = (shape: LoadingShape): number[] =>
  shape.actionWidths ?? times(shape.actions ?? 0).map((i) => (i === (shape.actions ?? 0) - 1 ? 128 : 96));

/** A list's filter row as the lists draw theirs, inside the table's frame: a search field, then a button or two. */
const Filters = () => (
  <ToolbarBand label="Filters" className="growth-loading-filters">
    <span className="fx-toolbar-grow">
      <Skeleton height="var(--fx-control-h)" />
    </span>
    <Skeleton width={88} height="var(--fx-control-h)" />
    <Skeleton width={144} height="var(--fx-control-h)" />
    <Skeleton width={72} height={22} />
  </ToolbarBand>
);

/**
 * A list: the library's own table (its frame, the filter row inside it, its head and its 48px rows; labelled records
 * on a phone, as the lists stack), each first cell a name over its detail, so the page lands where the shape stood.
 */
const Rows = ({ columns, rows = 8, pick = false, filters = false, embedded = false }: { columns: number; rows?: number; pick?: boolean; filters?: boolean; /** A section's table, on the page's ground. */ embedded?: boolean }) => (
  <div className="growth-loading-table">
    <Table caption="Loading" stack embedded={embedded} toolbar={filters ? <Filters /> : undefined}>
      <THead>
        <Tr>
          {times(columns).map((c) => (
            <Th key={c}>
              {c === 0 && pick ? (
                <span className="growth-loading-picked">
                  <Skeleton width={16} height={16} />
                  <Skeleton width={72} height={10} />
                </span>
              ) : (
                <Skeleton width={c === 0 ? 72 : 56} height={10} />
              )}
            </Th>
          ))}
        </Tr>
      </THead>
      <TBody>
        {times(rows).map((r) => (
          <Tr key={r}>
            {times(columns).map((c) => (
              <Td key={c}>
                {c === 0 ? (
                  <span className="growth-loading-picked">
                    {pick ? <Skeleton width={16} height={16} /> : null}
                    <Skeleton width={32} height={32} />
                    <span className="growth-loading-name">
                      <Skeleton width={[180, 140, 200, 120][r % 4]} height={14} />
                      <Skeleton width={[120, 160, 100, 140][r % 4]} height={10} />
                    </span>
                  </span>
                ) : (
                  <Skeleton width={[64, 88, 48, 72][(r + c) % 4]} height={12} />
                )}
              </Td>
            ))}
          </Tr>
        ))}
      </TBody>
    </Table>
  </div>
);

function Body({ shape }: { shape: LoadingShape }) {
  const filters = shape.filters ? <Filters /> : null;
  switch (shape.shape) {
    case "list":
      return (
        <>
          {shape.lead === "waiting" ? <WaitingLead /> : shape.lead ? <SkeletonCard lines={2} /> : null}
          <Rows columns={shape.columns ?? 4} pick={shape.pick} filters={shape.filters} />
        </>
      );
    case "sections":
      // Headed sections on the page's ground, as the page lays them out: its head, then its chart, table or quotes.
      return (
        <div className="growth-loading-sections">
          {(shape.sections ?? []).map((part, i) =>
            part.kind === "line" ? (
              // A sentence on the ground, under no heading: a line, and a second where it runs on.
              <p key={i} className="growth-loading-line">
                <Bar width={640} height={14} />
                <Bar width="72%" height={14} phone />
              </p>
            ) : part.kind === "rows" ? (
              <RuledRows key={i} rows={part.rows ?? 6} />
            ) : (
            <div key={i} className="growth-loading-section" data-framed={(part.kind === "table" && part.framed) || undefined}>
              <span className="growth-loading-section-head fx-section-title">
                <Skeleton width={160} height={18} />
                {part.kind === "table" && part.view ? <Skeleton width={80} height="var(--fx-control-h-sm)" /> : null}
              </span>
              {part.kind === "chart" ? (
                <Skeleton height={260} />
              ) : part.kind !== "table" ? (
                <>
                  {part.tools ? <Skeleton width={220} height="var(--fx-control-h)" /> : null}
                  <div className="growth-loading-quotes">{times(6).map((q) => <Skeleton key={q} height={[150, 190, 130, 170, 140, 180][q]} />)}</div>
                </>
              ) : (
                <Rows columns={part.columns} rows={part.rows ?? 4} embedded={!part.framed} />
              )}
            </div>
            ),
          )}
        </div>
      );
    case "choices":
      // One column of choices beside the form they start (New journey): each choice its mark, name and line, and
      // beside them what the chosen one does, a few fields and the button (journeys.css lays both out).
      return (
        <div className="growth-jn-new-layout">
          <div className="growth-loading-section">
            <Skeleton width={72} height={14} />
            <div className="growth-loading-choices">
              {times(6).map((i) => (
                <div key={i} className="fx-radio-card growth-loading-choice">
                  <span className="growth-loading-picked">
                    <Skeleton width={32} height={32} />
                    <Skeleton width={[120, 80, 140, 130, 160, 190][i]} height={14} />
                    <Skeleton width={20} height={20} pill />
                  </span>
                  <Skeleton width={["88%", "72%", "80%", "94%", "86%", "78%"][i]} height={12} />
                  {i > 2 ? <Skeleton width="40%" height={12} /> : null}
                </div>
              ))}
            </div>
          </div>
          <div className="growth-jn-new-side">
            <div className="growth-jn-new-steps">
              <Skeleton width={160} height={14} />
              {times(6).map((i) => <Skeleton key={i} width={[96, 72, 112, 72, 180, 200][i]} height={12} />)}
            </div>
            {times(3).map((i) => (
              <div key={i} className="growth-stack-tight">
                <Skeleton width={72} height={14} />
                <Skeleton width={[160, 220, 260][i]} height={12} />
                <Skeleton height="var(--fx-control-h)" />
              </div>
            ))}
            <Skeleton width={300} height={12} />
            <Skeleton width={124} height="var(--fx-control-h)" />
          </div>
        </div>
      );
    case "studio":
      // The Studio: the card where a draft is asked for, then the drafts, beside the voice and the routines
      // (studio.css lays them out, the voice and the routines first on a phone).
      return (
        <div className="growth-studio">
          <div className="growth-studio-main">
            <div className="growth-desk">
              <span className="growth-loading-picked">
                <Skeleton width={32} height={32} />
                <span className="growth-loading-name">
                  <Skeleton width={200} height={22} />
                  <Skeleton width={280} height={12} />
                </span>
              </span>
              <Skeleton height="var(--fx-control-h)" />
              <span className="growth-loading-name">
                <Skeleton width={140} height={14} />
                <Skeleton width={220} height={12} />
              </span>
              <Skeleton height={102} />
              <span className="growth-loading-name">
                <Skeleton width={80} height={14} />
                <Skeleton width={160} height={12} />
              </span>
              <Skeleton height="var(--fx-control-h)" />
              <span className="growth-loading-name">
                <Skeleton width={120} height={14} />
                <Skeleton width={240} height={12} />
              </span>
              {times(3).map((i) => (
                <span key={i} className="growth-loading-picked">
                  <Skeleton width={18} height={18} />
                  <span className="growth-loading-name">
                    <Skeleton width={["80%", "86%", "64%"][i]} height={14} />
                    <Skeleton width={[200, 220, 96][i]} height={12} />
                  </span>
                </span>
              ))}
            </div>
            <div className="growth-loading-section growth-studio-drafts">
              <Skeleton width={120} height={22} />
              <div className="growth-loading-cards">{times(3).map((i) => <SkeletonCard key={i} lines={3} />)}</div>
            </div>
          </div>
          <div className="growth-studio-aside">
            <div className="growth-loading-section">
              <Skeleton width={120} height={16} />
              <SkeletonText lines={2} />
              {times(3).map((i) => (
                <span key={i} className="growth-loading-name">
                  <Skeleton width={96} height={10} />
                  <Skeleton width={[220, 200, 140][i]} height={20} />
                </span>
              ))}
            </div>
            <div className="growth-loading-section">
              <Skeleton width={80} height={16} />
              {times(3).map((i) => (
                <span key={i} className="growth-loading-picked">
                  <Skeleton width={32} height={32} />
                  <span className="growth-loading-name">
                    <Skeleton width={[180, 150, 170][i]} height={14} />
                    <Skeleton width={[200, 220, 180][i]} height={10} />
                  </span>
                </span>
              ))}
            </div>
          </div>
        </div>
      );
    case "cards":
      return (
        <>
          {shape.tiles ? <SkeletonTiles count={shape.tiles} /> : null}
          {filters}
          <div className="growth-loading-cards">{times(6).map((i) => <SkeletonCard key={i} lines={3} />)}</div>
        </>
      );
    case "results":
      return (
        <>
          {filters}
          {shape.tiles ? <div className="growth-loading-tiles" data-count={shape.tiles}>{times(shape.tiles).map((i) => <Skeleton key={i} height={180} />)}</div> : null}
          <div className="growth-loading-split">
            <Skeleton height={360} />
            <Section lines={6} />
          </div>
          {shape.pair ? (
            <div className="growth-loading-pair">
              {times(2).map((i) => (
                <div key={i} className="growth-loading-section">
                  <span className="growth-loading-section-head fx-section-title">
                    <Skeleton width={[220, 180][i]} height={18} />
                  </span>
                  <Skeleton height={320} />
                </div>
              ))}
            </div>
          ) : shape.columns ? (
            <Rows columns={shape.columns} rows={5} />
          ) : null}
        </>
      );
    case "record":
      return (
        <>
          {shape.tiles ? <SkeletonTiles count={shape.tiles} /> : null}
          <Section lines={4} />
          {shape.columns ? <Rows columns={shape.columns} rows={5} /> : <Section lines={3} />}
        </>
      );
    case "form":
      return (
        <div className="growth-loading-form">
          {times(4).map((i) => (
            <div key={i} className="growth-stack-tight">
              <Skeleton width={120} height={12} />
              <Skeleton height={40} />
            </div>
          ))}
          <Skeleton width={120} height={36} />
        </div>
      );
    case "settings":
      return (
        // The library's settings frame (its container decides menu or picker, as the page's does): the menu beside
        // the column where there is room, else the picker above it.
        <div className="fx-settings-layout-frame">
        <div className="growth-loading-settings">
          <div className="growth-loading-menu">{times(9).map((i) => <Skeleton key={i} width={i % 4 === 0 ? 64 : 140} height={i % 4 === 0 ? 10 : 16} />)}</div>
          <div className="growth-loading-picker">
            <Skeleton height="var(--fx-control-h)" />
          </div>
          <div className="growth-loading-column">
            <Section lines={3} />
            <Section lines={3} />
          </div>
        </div>
        </div>
      );
    case "calendar":
      return (
        <div className="growth-loading-month">
          {times(7).map((i) => <span key={`d${i}`} className="growth-loading-weekday"><Skeleton width={28} height={10} /></span>)}
          {times(42).map((i) => (
            <span key={i}>
              <Skeleton width={20} height={12} />
              {i % 4 === 1 ? <Skeleton height={22} /> : null}
            </span>
          ))}
        </div>
      );
    case "conversation":
      return (
        <div className="growth-loading-split">
          <Rows columns={2} rows={6} />
          <Section lines={6} />
        </div>
      );
    case "timeline":
      // A timeline page (Plans, a plan): its Live or Archived choice, or a record's band of facts and a section, then
      // its things by month, each a dot, a title over its detail and a row of small pictures.
      return (
        <>
          {shape.filters ? (
            <span className="growth-loading-picked">
              <Skeleton width={144} height="var(--fx-control-h-sm)" />
              <Skeleton width={64} height={22} />
            </span>
          ) : null}
          {shape.tiles ? (
            <div className="growth-loading-facts">
              {times(shape.tiles).map((i) => (
                <span key={i} className="growth-loading-name">
                  <Skeleton width={64} height={10} />
                  <Skeleton width={[140, 96, 160, 72][i % 4]} height={16} />
                </span>
              ))}
            </div>
          ) : null}
          {shape.lead ? <Section lines={2} /> : null}
          <div className="growth-loading-timeline">
            <Skeleton width={96} height={12} />
            {times(4).map((i) => (
              <div key={i} className="growth-loading-event">
                <Skeleton width={24} height={24} />
                <span className="growth-loading-name">
                  <Skeleton width={[180, 140, 200, 160][i]} height={14} />
                  <Skeleton width={[120, 160, 100, 140][i]} height={10} />
                  <span className="growth-loading-picked">{times(i % 2 ? 2 : 3).map((t) => <Skeleton key={t} width={48} height={40} />)}</span>
                </span>
              </div>
            ))}
          </div>
        </>
      );
    case "preview":
      return <Skeleton height={480} />;
    case "editor":
      return <EditorPanels />;
    case "home":
      // What needs this person, then the campaign that matters now: its name, its goal, how far, what is gone and next.
      return (
        <>
          <Skeleton height={196} />
          <Section lines={2} />
          <div className="growth-loading-next" data-three>{times(3).map((i) => <Skeleton key={i} height={120} />)}</div>
          <Section lines={4} />
        </>
      );
  }
}

/** Campaigns' top: what waits for a person, two cards with the email in them, beside the next to go (emails.css). */
const WaitingLead = () => (
  <div className="growth-emails-top">
    <div className="growth-loading-section">
      <span className="growth-loading-name">
        <Skeleton width={140} height={18} />
        <Skeleton width={360} height={12} />
      </span>
      <div className="growth-loading-waiting">
        <Skeleton height={436} />
        <Skeleton height={436} />
      </div>
    </div>
    <div className="growth-emails-next">
      <Skeleton height={200} />
    </div>
  </div>
);

/** Ruled rows on the page's ground under no heading (Topics, audience.css): each its name and line, its share, ⋯. */
const RuledRows = ({ rows }: { rows: number }) => (
  <ul className="growth-rows growth-loading-rows" aria-hidden="true">
    {times(rows).map((r) => (
      <li key={r} className="growth-row growth-topic-row">
        <span className="growth-row-main">
          <span className="growth-row-title">
            <Skeleton width={[150, 200, 140, 110, 130, 100][r % 6]} height={14} />
            <Skeleton width={[140, 180, 150, 150, 150, 140][r % 6]} height={18} pill />
          </span>
          <span className="growth-row-line">
            <Bar width={["32%", "56%", "30%", "20%", "30%", "46%"][r % 6]} height={12} />
          </span>
        </span>
        <span className="growth-topic-share">
          <span className="growth-topic-figures">
            <Bar width={96} height={14} />
          </span>
          <Skeleton height={8} pill />
        </span>
        <Skeleton width={24} height={24} />
      </li>
    ))}
  </ul>
);

/** A section on the page's ground: its heading, then its lines; no card. */
const Section = ({ lines }: { lines: number }) => (
  <div className="growth-loading-section">
    <Skeleton width={160} height={18} />
    <SkeletonText lines={lines} />
  </div>
);

/** An editor has no page head: its own slim bar, then the work beside its settings. */
function EditorLoading() {
  const { crumbs } = usePageFrame();
  return (
    <Loading label="Opening the editor">
      <TopBar className="growth-editor-head" crumbs={[...crumbs.slice(0, -1), { label: <Bar width={160} height={16} /> }]} />
      <EditorPanels />
    </Loading>
  );
}

function EditorPanels() {
  return (
    <div className="growth-loading-editor">
      <Skeleton height={560} />
      <div className="growth-loading-section">
        <Skeleton width={140} height={16} />
        <SkeletonText lines={4} />
        <Skeleton height={40} />
        <Skeleton height={40} />
      </div>
    </div>
  );
}

/**
 * The one waiting boundary of the signed-in pages, in the layout around them. The next page's shape is drawn on the
 * press itself (`opening`, from the shell), however slow the line, over the last page, which is kept aside in case the
 * move fails; then, keyed by the page the main slot holds, until that page has been read. A change of filters (the same
 * page) keeps what is drawn, and the review drawer (its own slot) leaves the page behind it alone. It stands in for a
 * `loading.tsx` in every folder: Next draws one only where a folder has its own.
 *
 * Signed-in pages only. Past a boundary a page answers 200 before it has run, so a public page, which must say 404 for
 * what is not there, never sits inside one. Nor does a record opened by its address (a pasted link, a reload), until
 * the person moves on from it: a wrong or erased one is a real 404.
 */
export function PageBoundary({ children }: { children: ReactNode }) {
  const page = useSelectedLayoutSegments().join("/");
  const { opening, pathname } = usePageFrame();
  const [record, setRecord] = useState(() => (routeOf(pathname)?.includes("[") ? page : null));
  if (record !== null && record !== page) setRecord(null);
  return (
    <>
      {opening ? <PageLoading /> : null}
      <Activity mode={opening ? "hidden" : "visible"}>
        {record === page ? (
          children
        ) : (
          <Suspense key={page} fallback={<PageLoading />}>
            {children}
          </Suspense>
        )}
      </Activity>
    </>
  );
}
