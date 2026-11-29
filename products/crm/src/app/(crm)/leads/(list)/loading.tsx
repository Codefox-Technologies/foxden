import type { CSSProperties } from "react";
import { Skeleton } from "@brand/react/Skeleton";
import { ListSkeleton } from "@/components/list-skeleton";
import deck from "../lead-deck.module.css";

// The page's own shape in the view the URL asks for, so nothing moves when it
// arrives (Dorian, Corwin): the heading with its buttons, the bar
// with the filter chip and the four views, the three tabs, the results line,
// then the table (rows three lines tall), the compact table, the deck or the
// board.
export default function LeadsLoading() {
  return (
    <ListSkeleton
      head={[65, 249]}
      actions={[109, -95, -98, 107]}
      filter={249}
      views={["table", "compact", "cards", "board", "calendar"]}
      viewSwitch={339}
      viewSwitchOnMobile
      tabs={[107, 116, 110]}
      results={[180, 171]}
      table={{ columns: 7, row: 80 }}
      compact={{ columns: 7, row: 58, head: 60 }}
      board={{ columns: 3, card: 222 }}
      cards={<DeckSkeleton />}
    />
  );
}

/** `LeadDeck`: its toolbar, the focused card on the stage, the slider line and the strip of names. */
function DeckSkeleton() {
  return (
    <section className={deck.deck}>
      <div className={deck.toolbar}>
        <div className="space-y-2">
          <Skeleton width={110} height={16} />
          <Skeleton width={190} height={12} />
        </div>
        <div className={deck.controls}>
          <Skeleton width={38} height={30} />
          <Skeleton width={64} height={12} />
          <Skeleton width={38} height={30} />
        </div>
      </div>
      {/* The stage is the focused card's height and 48px: a card of six facts. */}
      <div className={deck.stage} style={{ height: 459 }}>
        <div className={`${deck.card} ${deck.focused}`} style={{ "--offset": 0, "--depth": 0 } as CSSProperties}>
          <div className={deck.identity}>
            <Skeleton width={56} height={56} pill style={{ flex: "none" }} />
            <div className="w-full space-y-2">
              <Skeleton width="80%" height={22} />
              <Skeleton width="60%" height={12} />
            </div>
          </div>
          <div className={deck.badges}>
            <Skeleton width={120} height={22} pill />
            <Skeleton width={72} height={22} pill />
          </div>
          <div className={deck.facts}>
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="space-y-1.5">
                <Skeleton width={56} height={11} />
                <Skeleton width="70%" height={14} />
              </div>
            ))}
          </div>
          <Skeleton width={112} height={36} className={deck.open} />
        </div>
      </div>
      <div className={deck.navigator}>
        <Skeleton width={240} height={14} />
        <Skeleton width={200} height={14} pill />
      </div>
      <div className={deck.strip}>
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <Skeleton key={i} width={150} height={38} style={{ flex: "none" }} />
        ))}
      </div>
    </section>
  );
}
