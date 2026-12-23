import { Suspense } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { RecordCard } from "@/components/record/parts";
import { Badge, timeAgo } from "@/components/ui";
import type { DealRoom } from "@/modules/library/rooms";
import type { ClientShelf } from "@/modules/library/shelf";
import { AppAction, AppNote, AppRecord } from "@brand/react/OtherApp";

const STATE_TONE = { draft: "neutral", published: "good", closed: "neutral" } as const;

/**
 * The rooms are asked of Library as the person looking (`shelf`). A room they may not open is still here
 * once somebody visited it, since its visits are on this deal's timeline.
 */
export async function RoomCard({ visited, shelf, newRoomUrl }: { visited: DealRoom[]; shelf: Promise<ClientShelf>; newRoomUrl: string }) {
  const t = await getTranslations("deals.page.room");
  return (
    <RecordCard
      title={t("title")}
      head={
        <AppAction app="library" size="sm" href={newRoomUrl}>
          {t("newRoom")}
        </AppAction>
      }
    >
      <Suspense fallback={<p className="px-4 py-3 text-sm text-muted-foreground">{t("reading")}</p>}>
        <Rooms visited={visited} shelf={shelf} />
      </Suspense>
    </RecordCard>
  );
}

async function Rooms({ visited, shelf }: { visited: DealRoom[]; shelf: Promise<ClientShelf> }) {
  const [t, locale, held] = await Promise.all([getTranslations("deals.page.room"), getLocale(), shelf]);
  const linked = held.state === "found" ? held.rooms : [];
  const visitsOf = new Map(visited.map((v) => [v.roomId, v]));
  const rows = [
    ...linked.map((r) => ({ id: r.id, name: r.name, room: r, visits: visitsOf.get(r.id) })),
    ...visited.filter((v) => !linked.some((r) => r.id === v.roomId)).map((v) => ({ id: v.roomId, name: v.name, room: null, visits: v })),
  ];
  return (
    <>
      {rows.length ? (
        <ul className="divide-y divide-border">
          {rows.map(({ id, name, room, visits }) => (
            <li key={id} className="px-4 py-2.5">
              <AppRecord
                app="library"
                name={name}
                href={room?.url}
                state={room ? <Badge tone={STATE_TONE[room.state]}>{t(`state.${room.state}`)}</Badge> : undefined}
                detail={
                  visits
                    ? `${t("visits", { visits: visits.visits, people: visits.people })} · ${t("last", { ago: timeAgo(visits.lastVisitAt, locale) })}`
                    : t("invited", { people: room!.people })
                }
              />
            </li>
          ))}
        </ul>
      ) : held.state !== "silent" ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">{t(held.state === "found" ? "empty" : held.state === "off" ? "off" : "unseen")}</p>
      ) : null}
      {held.state === "silent" ? <AppNote app="library" state="silent" className="px-4 py-3">{t("silent")}</AppNote> : null}
    </>
  );
}
