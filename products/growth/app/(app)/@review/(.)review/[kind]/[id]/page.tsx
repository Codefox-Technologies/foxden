import NextLink from "next/link";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { waitingForPeople } from "@/lib/outward/registry";
import { askKey, drawerQueue, inScope, reviewHref, reviewScopeOf } from "@/components/outward/WaitingForYou";
import { loadReview } from "@/components/review/load";
import { ReviewDrawer } from "@/components/review/ReviewDrawer";
import { askPageFor } from "../../../../review/where";
import { waitingWords } from "@/lib/outward/words";
import "@/components/review/review.css";

export const dynamic = "force-dynamic";

export default async function ReviewDrawerRoute({ params, searchParams }: { params: Promise<{ kind: string; id: string }>; searchParams: Promise<{ in?: string | string[]; decide?: string | string[] }> }) {
  const user = await requirePageUser();
  const { kind, id: raw } = await params;
  // The set the opening list showed ("2 waiting"), so J and K stay in it.
  const scope = reviewScopeOf(await searchParams);
  const id = decodeURIComponent(raw);
  const db = getDb();
  // Only what may be released: a line due by hand is no release, and opens on its post's page.
  const all = drawerQueue(await waitingForPeople(db, user));
  const item = all.find((i) => i.kind === kind && i.id === id) ?? null;
  const scoped = inScope(all, scope);
  // An ask opened from outside its set (a link kept from before) still moves through the whole queue.
  const queue = item && !scoped.includes(item) ? all : scoped;
  const review = item ? await loadReview(db, user, item) : null;
  const page = await askPageFor(db, kind, id);
  return (
    <ReviewDrawer
      queue={queue.map((i) => ({ key: askKey(i), href: reviewHref(i, queue === scoped ? scope ?? undefined : undefined) }))}
      current={review && item ? askKey(item) : null}
      heading={waitingWords(!item || item.decide)}
      decision={review?.decision ?? null}
      readOnly={review?.readOnly ?? null}
    >
      {review ? (
        review.body
      ) : (
        <div className="growth-review growth-review-gone">
          <h3 className="growth-review-title">This no longer waits for a person.</h3>
          <p>Someone has decided it, or it changed since this list was drawn.</p>
          {page ? (
            <NextLink className="growth-section-link" href={page}>
              Open its page
            </NextLink>
          ) : null}
        </div>
      )}
    </ReviewDrawer>
  );
}
