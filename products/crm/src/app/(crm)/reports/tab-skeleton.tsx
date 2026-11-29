import type { ReactNode } from "react";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { cx } from "@/components/ui";
import type { ReportTab } from "./params";

/**
 * Each tab's own shape while its queries load, below the header and the tab
 * row that are already on screen: the same sentences, pictures, bars and lists
 * in the same grids, so nothing jumps when the tab arrives.
 */

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

function Card({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <div className={cx("fx-card overflow-hidden", className)}>
      <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4"><Skeleton width={180} height={18} /><Skeleton width={96} height={18} pill /></div>
      {children}
    </div>
  );
}

/** A written headline: two or three lines of text. */
const Lines = ({ count = 2 }: { count?: number }) => (
  <div className="space-y-2.5">{range(count).map((i) => <Skeleton key={i} height={14} width={i === count - 1 ? "60%" : "92%"} />)}</div>
);

/** Labelled bars, one a row: the stage ladders and the dumbbells. */
const BarRows = ({ count }: { count: number }) => (
  <div className="space-y-3">
    {range(count).map((i) => (
      <div key={i} className="grid grid-cols-[minmax(6.5rem,11rem)_1fr_7rem] items-center gap-4">
        <Skeleton height={14} width="80%" /><Skeleton height={12} width={`${90 - i * 12}%`} /><Skeleton height={14} />
      </div>
    ))}
  </div>
);

/** A picture's box: a flow, columns or a grid. */
const Plot = ({ height }: { height: number }) => <Skeleton height={height} />;

function Rows({ count }: { count: number }) {
  return (
    <div className="divide-y divide-border">
      {range(count).map((i) => (
        <div key={i} className="flex items-center gap-3 px-5 py-3">
          <Skeleton width={32} height={32} pill />
          <div className="flex-1 space-y-2"><Skeleton width="35%" height={14} /><Skeleton width="55%" height={12} /></div>
          <Skeleton width={72} height={12} />
        </div>
      ))}
    </div>
  );
}

function Table({ rows }: { rows: number }) {
  return (
    <div className="space-y-3 px-5 py-4">
      <Skeleton height={12} width="90%" />
      {range(rows).map((i) => <Skeleton key={i} height={16} width={i % 3 === 2 ? "70%" : "100%"} />)}
    </div>
  );
}

/** One bar split in parts, and its chips. */
const Split = () => (
  <div className="space-y-3"><Skeleton height={12} /><div className="flex gap-2">{range(3).map((i) => <Skeleton key={i} width={96} height={24} pill />)}</div></div>
);

export function TabSkeleton({ tab, signature = false }: { tab: ReportTab; signature?: boolean }) {
  return (
    <Loading>
      {tab === "overview" ? (
        <div className="space-y-6">
          <Card><div className="grid lg:grid-cols-[5fr_7fr]"><div className="px-5 py-5"><Lines count={4} /></div><div className="px-5 py-5"><BarRows count={7} /></div></div></Card>
          <Card><div className="space-y-4 px-5 py-5"><Plot height={240} /><BarRows count={5} /></div></Card>
          <div className="grid gap-6 lg:grid-cols-2">{range(2).map((i) => <Card key={i}><div className="space-y-4 px-5 py-5"><Lines count={1} /><Split /></div></Card>)}</div>
          {signature ? <Card><div className="space-y-4 px-5 py-5"><Lines count={1} /><Skeleton height={8} /></div></Card> : null}
        </div>
      ) : null}
      {tab === "leads" ? (
        <div className="space-y-6">
          <Card><div className="space-y-5 px-5 py-5"><Lines count={1} /><BarRows count={6} /></div></Card>
          <Card><div className="px-5 py-5"><Table rows={6} /></div></Card>
          <div className="grid gap-6 lg:grid-cols-2">{range(2).map((i) => <Card key={i}><div className="space-y-4 px-5 py-5"><Lines count={1} /><Split /></div></Card>)}</div>
          <Card><div className="p-5"><Plot height={180} /></div></Card>
        </div>
      ) : null}
      {tab === "calls" ? (
        <div className="space-y-6">
          <Card><div className="space-y-4 px-5 py-5"><Lines count={2} /><Plot height={168} /></div></Card>
          <Card><div className="space-y-4 px-5 py-5"><Lines count={1} /><Plot height={190} /></div></Card>
          <Card><div className="px-5 py-4"><Split /></div></Card>
          <Card><Rows count={6} /></Card>
        </div>
      ) : null}
      {tab === "cycle" ? (
        <div className="space-y-6">
          <Card><div className="grid gap-6 px-5 py-5 sm:grid-cols-2">{range(2).map((i) => <Lines key={i} count={3} />)}</div></Card>
          <Card><Table rows={7} /></Card>
          <Card><Rows count={5} /></Card>
        </div>
      ) : null}
      {tab === "meetings" ? (
        <div className="space-y-6">
          <Card><div className="space-y-5 px-5 py-5"><Lines count={1} /><div className="grid gap-6 lg:grid-cols-2"><Split /><Split /></div></div></Card>
          <Card>
            <div className="flex gap-2 border-b border-border px-5 py-3"><Skeleton height={32} style={{ flex: "1 1 200px" }} /><Skeleton width={96} height={32} /><Skeleton width={72} height={32} /></div>
            <Rows count={6} />
          </Card>
        </div>
      ) : null}
      {tab === "engagement" ? (
        <div className="space-y-6">
          <Lines count={1} />
          <div className="grid gap-6 lg:grid-cols-[3fr_2fr]"><Card><div className="p-5"><Plot height={280} /></div></Card><Card><div className="space-y-5 px-5 py-5"><Split /><Split /></div></Card></div>
          <Card><Table rows={8} /></Card>
        </div>
      ) : null}
    </Loading>
  );
}
