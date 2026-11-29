import { ArrowUpRight } from "lucide-react";
import { buttonClass } from "@brand/react/controls";
import { RecordCard } from "@/components/record/parts";
import { timeAgo } from "@/components/ui";
import type { DealRoom } from "@/modules/library/rooms";

/**
 * The deal's rooms in Library (phase 2's deal rooms): each room its visits came from, and the way to make
 * a new one for this deal, which Library opens with the deal's people suggested as its invitees.
 */
export function RoomCard({ rooms, newRoomUrl, words, locale }: {
  rooms: DealRoom[];
  newRoomUrl: string;
  words: { title: string; newRoom: string; empty: string; visits: (n: number, people: number) => string; last: (ago: string) => string };
  locale: string;
}) {
  return (
    <RecordCard
      title={words.title}
      head={
        <a href={newRoomUrl} target="_blank" rel="noopener noreferrer" className={buttonClass({ variant: "secondary", size: "sm" })}>
          {words.newRoom}
          <ArrowUpRight size={13} aria-hidden />
        </a>
      }
    >
      {rooms.length ? (
        <ul className="divide-y divide-border">
          {rooms.map((r) => (
            <li key={r.roomId} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-4 py-2.5">
              <span className="min-w-0 truncate text-sm font-medium">{r.name}</span>
              <span className="text-xs text-muted-foreground">
                {words.visits(r.visits, r.people)} · {words.last(timeAgo(r.lastVisitAt, locale))}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-sm text-muted-foreground">{words.empty}</p>
      )}
    </RecordCard>
  );
}
