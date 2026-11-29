"use client";

import { useCallback, useState, type CSSProperties } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ConfirmProvider, Drawer, DrawerHeader, useConfirm } from "@/packages/brand/react/Dialog";
import { ArtifactFrame } from "@/components/artifacts/ArtifactFrame";
import type { FrameAnswer } from "@/components/artifacts/actions";
import { groundTone } from "@/components/artifacts/frame-messages";
import { CONFIRM_MIN_MS, questionWords, resolveItem, type RoomElements } from "@/lib/rooms/elements";
import type { FrontSectionData } from "@/lib/rooms/front-data";
import { roomPath } from "@/lib/outsiders/session";
import { AskForm, type MyQuestion } from "../AskForm";
import { rememberGround } from "../DoorGround";
import { emitRoom, ROOM_ACTIVE, ROOM_SECTION, type RoomActiveDetail, type RoomSectionDetail } from "../events";
import { FrontCredit, FrontItem } from "../front/Front";
import { readMost, roomApi, storedVisit } from "../RoomTracker";
import visitor from "../visitor.module.css";
import visits from "../visits.module.css";
import styles from "./custom.module.css";

/**
 * A custom room (the owner's ruling): the page its author designed is
 * the room. It fills the window from the first pixel, in its sandboxed frame, and places the room's working parts
 * itself. This is the page's half of that:
 *
 * - **An item is opened here, from the server's own list.** The frame names an item; `resolveItem` looks the name up
 *   among the items this reader was listed (`room.items`), and the address gone to is the one the server built for
 *   it (`hrefs`), a shut item's leading to its step as the standard list's does. A name that is no item of this
 *   room goes to no address: the room's own list opens in its drawer, so a press is never dead.
 * - **A question is sent here, after the reader says yes.** The frame hands over words; the reader is shown them
 *   and presses Send, and only then do they go, by the call the room's own form makes (`/r/<t>/api/ask`, the
 *   visitor's own cookie, the server's limits). The words sent are the words shown (`questionWords`), and a yes
 *   that comes before the dialog could have been read is not taken (`CONFIRM_MIN_MS`). A preview sends nothing.
 * - **Nobody is stranded.** `needs` is what the stored page leaves out (an item no list or link of its reaches, the
 *   question box), decided on the server from the page's own source. For that, and whenever the page's scripts
 *   are not running, one small button opens the room's own drawer: the list and the question form, in the
 *   room's colour. A page that places everything gets no button.
 * - **What stays Library's** is one thin strip under the page, on the colour the page itself stands on.
 */
export interface CustomRoomProps {
  token: string;
  home: { id: string; title: string };
  guard: string;
  mint: () => Promise<FrameAnswer>;
  report: (token: string) => Promise<void>;
  reader: Record<string, string>;
  room: RoomElements;
  /** The list as the standard front page would draw it for this reader, for the drawer. */
  sections: FrontSectionData[];
  /** Each item's address, by its key: built on the server, the only addresses this page goes to. */
  hrefs: Record<string, string>;
  /** The reader's own reading marks, by item id. */
  marks: Record<string, string>;
  needs: { items: boolean; ask: boolean };
  ask: { asked: string | null; contact: string | null; to: string | null; mail: boolean; questions: MyQuestion[] };
  organisation: string;
  preview: boolean;
  /** False where the room's printing is off: the page is left out of a print. */
  print: boolean;
}

export function CustomRoom(props: CustomRoomProps) {
  // The question's confirmation is drawn inside the room, so it wears the room's colour.
  return (
    <div className={styles.wears}>
      <ConfirmProvider>
        <Room {...props} />
      </ConfirmProvider>
    </div>
  );
}

function Room({ token, home, guard, mint, report, reader, room, sections, hrefs, marks, needs, ask, organisation, preview, print }: CustomRoomProps) {
  const router = useRouter();
  const confirm = useConfirm();
  const [ground, setGround] = useState<string | null>(null);
  const [frame, setFrame] = useState<"loading" | "running" | "off">("loading");
  // Sent back from the form with no script (`?asked=`), the drawer is where its answer shows.
  const [open, setOpen] = useState(ask.asked !== null);
  const base = roomPath(token);
  const total = room.items.length;
  // A page whose scripts are off (or that was stopped) places nothing, whatever its source says.
  const listed = total > 0 && (needs.items || frame === "off");
  const asks = needs.ask || frame === "off";
  const tone = ground ? groundTone(ground) : null;
  const known = Object.fromEntries(Object.entries(reader).filter(([, value]) => value));

  const onOpen = useCallback(
    (name: string) => {
      const item = resolveItem(room.items, name);
      const href = item ? hrefs[item.key] : undefined;
      if (typeof href === "string") return router.push(href);
      // A link naming nothing this room holds (a layout made for another room) is never a dead press: the room's own list opens.
      if (room.items.length) setOpen(true);
    },
    [room.items, hrefs, router],
  );

  const onAsk = useCallback(
    async (body: string) => {
      if (preview || !room.ask.on) return { ok: false, note: "Off in a preview: nothing here is sent." };
      const words = questionWords(body);
      if (!words) return { ok: false, note: "" };
      const shown = performance.now();
      const yes = await confirm({
        title: "Send this question?",
        message: `It goes to ${ask.to ? `${ask.to} and ` : ""}the people who made this room: "${words}"`,
        confirmLabel: "Send question",
        cancelLabel: "Not yet",
        tone: "primary",
      });
      if (!yes) return { ok: false, note: "" };
      // Pressed before it could have been read: a click meant for the page, landing where the button appeared.
      if (performance.now() - shown < CONFIRM_MIN_MS) return { ok: false, note: "Not sent. Ask again, and press Send question once you have read it." };
      const res = await roomApi(token, "ask", { sid: storedVisit(token), item: home.id, section: readMost(), body: words });
      if (!res?.ok) return { ok: false, note: ask.contact ? `That did not send. Try again, or write to ${ask.contact}.` : "That did not send. Try again in a while." };
      router.refresh();
      return { ok: true, note: "Thank you. Your question was sent. Its answer comes to this room, under Your questions." };
    },
    [preview, room.ask.on, confirm, ask.to, ask.contact, token, home.id, router],
  );

  const label = listed ? "In this room" : "Ask a question";
  return (
    <div className={styles.room} style={ground ? ({ "--custom-ground": ground } as CSSProperties) : undefined} data-custom-room="" data-frame={frame}>
      <main id="main" className={`${styles.stage} ${print ? "" : styles.hidden}`}>
        <h1 className="fx-sr-only">{room.name}</h1>
        <ArtifactFrame
          title={home.title}
          guard={guard}
          mint={mint}
          report={report}
          reader={known}
          room={room}
          onOpen={onOpen}
          onAsk={onAsk}
          onTone={(colour) => {
            setGround(colour);
            // The steps of this link (the code on a later visit, a closed room) stand on the same ground: ../DoorGround.tsx.
            if (!preview) rememberGround(base, colour);
          }}
          onRunning={setFrame}
          onSection={(section, visible) => emitRoom<RoomSectionDetail>(ROOM_SECTION, { item: home.id, section, visible })}
          onActive={() => emitRoom<RoomActiveDetail>(ROOM_ACTIVE, { item: home.id })}
        />
      </main>
      <footer className={styles.strip} data-tone={tone ?? undefined} data-dock={listed || asks ? "" : undefined}>
        <span className={styles.stripLinks}>
          <span>A room from {organisation}</span>
          <Link href={`${base}/privacy`}>What this room records</Link>
          {!(listed || asks) && ask.questions.length > 0 && (
            <button type="button" className={styles.stripButton} onClick={() => setOpen(true)} aria-haspopup="dialog">
              Your questions ({ask.questions.length})
            </button>
          )}
        </span>
        <span>
          <FrontCredit />
        </span>
      </footer>
      {(listed || asks) && (
        <div className={styles.dock}>
          <button type="button" className={styles.dockButton} onClick={() => setOpen(true)} aria-haspopup="dialog" data-room-dock="">
            <span>{label}</span>
            {listed && <span className={styles.dockCount}>{total}</span>}
          </button>
        </div>
      )}
      <Drawer open={open} onClose={() => setOpen(false)} size="lg">
        <DrawerHeader title={room.name} subtitle={`A room from ${organisation}`} closeLabel="Close" />
        <div className={styles.sheet}>
          {total > 0 && (
            <section className={styles.sheetList} aria-labelledby="room-items">
              <h2 id="room-items" className={visitor.eyebrow}>
                In this room
              </h2>
              <div className={visitor.sections}>
                {sections.map((s, n) => (
                  <div key={n} className={visitor.sectionBlock}>
                    {s.heading && <h3 className={visitor.sectionHead}>{s.heading}</h3>}
                    <ul className={visitor.items}>
                      {s.items.map((item) => (
                        <li key={item.id}>
                          <Link className={visitor.item} href={hrefs[item.slug] ?? `${base}/`}>
                            <FrontItem item={item} mark={marks[item.id] && <span className={visits.mark}>{marks[item.id]}</span>} />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          )}
          <AskForm token={token} item={home.id} asked={ask.asked} contact={ask.contact} to={ask.to} mail={ask.mail} questions={ask.questions} home preview={preview} />
        </div>
      </Drawer>
    </div>
  );
}
