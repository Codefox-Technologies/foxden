"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { IconButton } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { safeLocal } from "@/packages/brand/react/storage";
import { Tabs } from "@/packages/brand/react/Tabs";
import type { RoomAccessMode } from "@/lib/rooms/rooms";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Input } from "@/packages/brand/react/inputs";
import { copyRoomLink } from "../WhoCanOpen";
import e from "./editor.module.css";

/**
 * A room's working surface: the room itself on the left, as its visitors see
 * it, and beside it one panel for everything that is not the room's content (Share, Activity, Settings). The panel
 * folds away on a wide screen; on a phone the room and each part of the panel are tabs of one strip. The room's bar
 * opens a part of the panel from anywhere under it (`useRoomSide`), and from a screen that has no panel it goes to
 * the room's page with that part open.
 */

export type SideTab = "share" | "activity" | "settings";

/** What Settings can ask the room's page to open: the rare things a room for a few documents does not show. */
export type RoomOption = "section" | "document" | "design" | "standard";

interface Side {
  tab: SideTab;
  /** A phone's one pane: the room, or a part of the panel. */
  pane: "room" | SideTab;
  folded: boolean;
  show: (tab: SideTab) => void;
  setPane: (pane: "room" | SideTab) => void;
  setFolded: (folded: boolean) => void;
  /** Counts up each time something asks for the Add people dialog. */
  addPeople: number;
  askAddPeople: () => void;
  /** The last thing Settings asked the room's page for; `n` counts up, so the same ask twice is two asks. */
  option: { what: RoomOption; n: number } | null;
  askOption: (what: RoomOption) => void;
  mount: (on: boolean) => void;
  /** What publishing hands over (the room's link, or the way on to adding people), shown by the provider so it outlives the Publish button. */
  published: (done: { access: RoomAccessMode; link: string | null }) => void;
}

const SideContext = createContext<Side | null>(null);
export const useRoomSide = () => useContext(SideContext);

const FOLD_KEY = "library:room-panel-folded";

export function RoomSideProvider({ roomId, roomName, children }: { roomId: string; roomName: string; children: ReactNode }) {
  const router = useRouter();
  const [tab, setTab] = useState<SideTab>("share");
  const [pane, setPane] = useState<"room" | SideTab>("room");
  const [folded, fold] = useState(false);
  const [addPeople, setAddPeople] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [option, setOption] = useState<{ what: RoomOption; n: number } | null>(null);
  const [done, setDone] = useState<{ access: RoomAccessMode; link: string | null } | null>(null);
  useEffect(() => fold(safeLocal.get(FOLD_KEY) === "1"), []);
  const setFolded = useCallback((next: boolean) => {
    fold(next);
    safeLocal.set(FOLD_KEY, next ? "1" : "0");
  }, []);
  const show = useCallback(
    (next: SideTab) => {
      if (!mounted) return void router.push(`/rooms/${roomId}?panel=${next}`);
      setTab(next);
      setPane(next);
      fold(false);
    },
    [mounted, roomId, router],
  );
  const value = useMemo<Side>(
    () => ({
      tab,
      pane,
      folded,
      show,
      setPane: (p) => {
        setPane(p);
        if (p !== "room") setTab(p);
      },
      setFolded,
      addPeople,
      askAddPeople: () => {
        show("share");
        setAddPeople((n) => n + 1);
      },
      option,
      askOption: (what) => {
        // On a phone the room is its own pane: what was asked for opens there.
        setPane("room");
        setOption((was) => ({ what, n: (was?.n ?? 0) + 1 }));
      },
      mount: setMounted,
      published: setDone,
    }),
    [tab, pane, folded, show, setFolded, addPeople, option],
  );
  return (
    <SideContext.Provider value={value}>
      {children}
      <Dialog open={!!done} onOpenChange={(next) => !next && setDone(null)}>
        <DialogContent size="md" closeLabel="Close">
          <DialogTitle>{roomName} is published</DialogTitle>
          {done?.link ? (
            <>
              <DialogDescription>{done.access === "open" ? "Send this link to whoever it is for. They say who they are and go straight in." : "Send this link to the people at the company. Each confirms their work email to get in."}</DialogDescription>
              <div className={e.publishedLink}>
                <Input readOnly value={done.link} aria-label="The room's link" onFocus={(event) => event.currentTarget.select()} />
                <button type="button" className="fx-btn fx-btn-primary" data-autofocus="" onClick={() => void copyRoomLink(done.link!, done.access)}>
                  <Icon name="link" />
                  <span>Copy link</span>
                </button>
              </div>
              <DialogFooter>
                <DialogClose className="fx-btn">Done</DialogClose>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogDescription>Nobody can open it until you add them. Each person gets a link of their own.</DialogDescription>
              <DialogFooter>
                <DialogClose className="fx-btn">Later</DialogClose>
                <button
                  type="button"
                  className="fx-btn fx-btn-primary"
                  onClick={() => {
                    setDone(null);
                    value.askAddPeople();
                  }}
                >
                  <Icon name="user-plus" />
                  <span>Add people</span>
                </button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </SideContext.Provider>
  );
}

export interface SideTabItem {
  value: SideTab;
  label: string;
  count?: number;
}

/** The room and its panel, side by side. `children` are the panel's `TabPanel`s. */
export function RoomWork({ canvas, tabs, initial, children }: { canvas: ReactNode; tabs: SideTabItem[]; initial: SideTab | null; children: ReactNode }) {
  const side = useRoomSide()!;
  const { mount } = side;
  useEffect(() => {
    mount(true);
    return () => mount(false);
  }, [mount]);
  // Opened with a part named (?panel=activity, or a link from another of the room's screens).
  useEffect(() => {
    if (!initial) return;
    side.setPane(initial);
    side.setFolded(false);
    // Only when the address names another part.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initial]);
  const tab = tabs.some((t) => t.value === side.tab) ? side.tab : tabs[0]!.value;
  return (
    <div className={e.work} data-pane={side.pane} data-folded={side.folded || undefined}>
      <div className={e.phoneTabs}>
        <Tabs label="This room" variant="pills" size="sm" value={side.pane} onValueChange={(v) => side.setPane(v as "room" | SideTab)} items={[{ value: "room", label: "Room" }, ...tabs]} />
      </div>
      <div className={e.stage}>{canvas}</div>
      {side.folded && (
        <div className={e.foldedRail}>
          <IconButton aria-label="Show the panel: sharing, activity and settings" onClick={() => side.setFolded(false)}>
            <Icon name="panel-right" />
          </IconButton>
        </div>
      )}
      {/* Kept mounted while folded, so a reply half written or people half added are still there when it opens. */}
      <aside className={e.side} aria-label="Sharing, activity and settings">
          <Tabs
            label="About this room"
            variant="pills"
            size="sm"
            className={e.sideTabs}
            value={tab}
            onValueChange={(v) => side.show(v as SideTab)}
            items={tabs}
            aside={
              <IconButton aria-label="Hide the panel" className={e.foldButton} onClick={() => side.setFolded(true)}>
                <Icon name="panel-right" />
              </IconButton>
            }
          >
            {children}
          </Tabs>
        </aside>
    </div>
  );
}
