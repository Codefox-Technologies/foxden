import type { ReactNode } from "react";
import { HeadBand } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";
import { Loading, Skeleton, SkeletonHeader, SkeletonTable } from "@/packages/brand/react/Skeleton";

/** Shaped like the page each becomes, so the swap doesn't jump. */
const some = (n: number) => Array.from({ length: n }, (_, i) => i);

function PanelRows({ rows, lead = false }: { rows: number; lead?: boolean }) {
  return (
    <div className="sx-pane" aria-hidden>
      <div className="sx-pane-head"><Skeleton width={150} height={16} /><Skeleton width={24} height={12} /></div>
      <ul className="sx-rows">
        {some(rows).map((i) => (
          <li key={i} className="sx-row" data-lead={lead ? "" : undefined}>
            {lead && <Skeleton width={64} height={12} />}
            <span className="sx-row-main"><Skeleton height={14} width={["62%", "78%", "48%", "70%"][i % 4]} /><Skeleton height={10} width={140} /></span>
            <Skeleton width={72} height={20} pill />
          </li>
        ))}
      </ul>
    </div>
  );
}

function Page({ title, overview = false, children }: { title?: string; overview?: boolean; children: ReactNode }) {
  return (
    <div className="wl-page sx-loading">
      <HeadBand className="sx-band" composition={overview ? "overview" : "collection"}>
        {title ? <PageHeader title={title} description={<Skeleton width={280} height={16} style={{ maxWidth: "100%" }} />} /> : <SkeletonHeader actions={1} />}
      </HeadBand>
      <Loading label={title ? `Loading ${title}` : undefined}>{children}</Loading>
    </div>
  );
}

export function HomeLoading() {
  return (
    <Page overview>
      <div className="sx-home-grid"><PanelRows rows={6} /><div className="sx-home-side"><PanelRows rows={2} /><PanelRows rows={2} /></div></div>
    </Page>
  );
}

export function ListLoading({ title }: { title?: string }) {
  return <Page title={title}><PanelRows rows={6} lead /><PanelRows rows={3} lead /></Page>;
}

export function TableLoading({ title, columns }: { title?: string; columns: number }) {
  return <Page title={title}><SkeletonTable columns={columns} rows={6} /></Page>;
}

export function CardsLoading({ title, height = 120 }: { title?: string; height?: number }) {
  return <Page title={title}><div className="sx-loading-cards">{some(8).map((i) => <Skeleton key={i} height={height} />)}</div></Page>;
}

export function WeekLoading({ title }: { title: string }) {
  return <Page title={title}><div className="sx-loading-week">{some(7).map((i) => <Skeleton key={i} height={160} />)}</div><PanelRows rows={3} /></Page>;
}

export function DetailLoading({ title }: { title?: string }) {
  return <Page title={title}><PanelRows rows={4} /><PanelRows rows={5} /></Page>;
}

export function BoardLoading() {
  return (
    <div className="wl-page sx-loading">
      <div className="sx-bh" aria-hidden>
        <div className="sx-bh-line"><Skeleton width={32} height={32} /><Skeleton width={180} height={24} /></div>
      </div>
      <div className="wl-row sx-vtabs sx-loading-tabs" aria-hidden><Skeleton width={96} height={16} /><Skeleton width={72} height={16} /></div>
      <Loading label="Loading the board">
        <div className="wl-row sx-loading-tools"><Skeleton width={120} height={32} />{some(4).map((i) => <Skeleton key={i} width={76} height={20} />)}</div>
        <SkeletonTable columns={7} rows={14} />
      </Loading>
    </div>
  );
}

export function RecordLoading() {
  return (
    <div className="wl-page wl-record-page sx-loading">
      <Loading label="Loading the record">
        <div className="sx-pane sx-loading-record">
          <Skeleton width={120} height={12} /><Skeleton width="48%" height={26} />
          <div className="wl-row">{some(3).map((i) => <Skeleton key={i} width={96} height={36} />)}</div>
          <div className="sx-loading-split"><div>{some(8).map((i) => <Skeleton key={i} height={18} width={["80%", "64%", "72%"][i % 3]} />)}</div><Skeleton height={320} /></div>
        </div>
      </Loading>
    </div>
  );
}
