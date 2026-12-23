import { Loading, Skeleton } from "@/packages/brand/react/Skeleton";

/**
 * A portal page while it is read: its title, a line, then cards. Only for the pages that are always there: a board's
 * and a record's own pages keep none, because one a client can't see must answer 404, and a page with a loading
 * state has already begun to answer 200.
 */
export function PortalLoading({ title, cards = 3 }: { title?: string; cards?: number }) {
  return (
    <>
      <header className="px-pagehead">
        <div>{title ? <h1 className="px-title">{title}</h1> : <Skeleton width={220} height={30} />}<p className="px-lede"><Skeleton width={260} height={16} /></p></div>
      </header>
      <Loading><div className="px-stack">{Array.from({ length: cards }, (_, i) => <Skeleton key={i} height={120} />)}</div></Loading>
    </>
  );
}
