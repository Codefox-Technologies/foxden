import { figure } from "@/lib/audience/words";
import { visitLength } from "@/lib/analytics/words";

/** Drawn only while Growth's pages (or the blog) tell visitors apart. */
export function VisitorLine({ visitors }: { visitors: { visitors: number; visits: number; bounces: number; visitSeconds: number } }) {
  const { visits } = visitors;
  const left = visits ? Math.round((visitors.bounces / visits) * 100) : null;
  return (
    <p className="growth-page-results-line" aria-label="Visitors">
      <b>{figure(visitors.visitors)}</b> {visitors.visitors === 1 ? "visitor" : "visitors"}
      {visits ? (
        <>
          ; <b>{figure(visits)}</b> {visits === 1 ? "visit" : "visits"} started here, <b>{left}%</b> of them left without opening another page, and a visit lasted <b>{visitLength(visitors.visitSeconds / visits)}</b> on average.
        </>
      ) : (
        "; no visit started here."
      )}
    </p>
  );
}
