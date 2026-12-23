"use client";

import { useEffect, useRef } from "react";
import type { Folder } from "@/lib/core/workspace/folders";
import type { NavBoard } from "@/lib/ui/nav-boards";
import { useWorkspaceChange } from "./workspace-change";
import { groupTarget, placements } from "@/lib/core/workspace/rail";

/**
 * The brand Rail draws plain links, which a browser already drags, so this listens on the rail. A drop is one
 * change set. The keyboard's way is the board's own menu, Move to folder. Only for someone who may propose
 * configuration.
 */
export function useRailDrag(boards: readonly NavBoard[], folders: readonly Folder[], enabled: boolean): void {
  const change = useWorkspaceChange();
  const live = useRef({ boards, folders, change });
  live.current = { boards, folders, change };
  useEffect(() => {
    if (!enabled) return;
    const cleanup = [...document.querySelectorAll<HTMLElement>("aside.fx-rail, aside.fx-drawer")].map((rail) => {
      let dragged: string | null = null;
      const keyOfLink = (a: Element | null) => (a instanceof HTMLAnchorElement && a.getAttribute("href")?.startsWith("/b/") ? decodeURIComponent(a.getAttribute("href")!.slice(3)) : null);
      const clear = () => rail.querySelectorAll("[data-drop]").forEach((el) => el.removeAttribute("data-drop"));
      const spot = (e: { target: EventTarget | null; clientY: number }): { body: HTMLElement; row: HTMLElement | null; after: boolean } | null => {
        const t = e.target as Element | null;
        const group = t?.closest<HTMLElement>(".fx-rail-group");
        const body = group?.querySelector<HTMLElement>(":scope > [id*='-group-']") ?? null;
        if (!group || !rail.contains(group) || !body || !groupTarget(body.id)) return null;
        const row = t?.closest<HTMLElement>(".fx-rail-row") ?? null;
        if (!row) return { body, row: null, after: true };
        const r = row.getBoundingClientRect();
        return { body, row, after: e.clientY > r.top + r.height / 2 };
      };
      const onStart = (e: DragEvent) => {
        dragged = keyOfLink((e.target as Element | null)?.closest(".fx-rail-link") ?? null);
        if (dragged && e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      };
      const onOver = (e: Pick<DragEvent, "target" | "clientY" | "preventDefault"> & { dataTransfer?: DataTransfer | null }) => {
        if (!dragged) return;
        const s = spot(e);
        clear();
        if (!s) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        if (s.row) s.row.dataset.drop = s.after ? "after" : "before";
        else s.body.closest<HTMLElement>(".fx-rail-group")!.dataset.drop = "into";
      };
      const onDrop = (e: Pick<DragEvent, "target" | "clientY" | "preventDefault">) => {
        const key = dragged;
        const s = key ? spot(e) : null;
        clear();
        dragged = null;
        if (!key || !s) return;
        e.preventDefault();
        const { boards: list, folders: fs, change: send } = live.current;
        const target = groupTarget(s.body.id)!;
        const folder = target.folder === null ? null : fs.find((f) => f.key === target.folder) ?? null;
        const shown = [...s.body.querySelectorAll(".fx-rail-link")].map(keyOfLink).filter((k): k is string => !!k && k !== key);
        const overKey = s.row ? keyOfLink(s.row.querySelector(".fx-rail-link")) : null;
        if (overKey === key) return;
        let at = overKey ? shown.indexOf(overKey) + (s.after ? 1 : 0) : shown.length;
        if (at < 0) at = shown.length;
        const keys = [...shown.slice(0, at), key, ...shown.slice(at)];
        const pos = (k: string) => list.find((b) => b.key === k)?.position ?? null;
        // Dropped on a folder's heading where nobody has placed a board: it joins the folder's alphabetical order.
        const intoUnplaced = !s.row && shown.every((k) => pos(k) === null);
        const moves = intoUnplaced ? [] : placements(keys.map((k) => ({ key: k, position: pos(k) })), at);
        const me = list.find((b) => b.key === key);
        const folderChanged = (me?.folderId ?? null) !== (folder?.id ?? null);
        const ops = new Map<string, Record<string, unknown>>();
        for (const m of moves) ops.set(m.key, { position: m.position });
        if (folderChanged) ops.set(key, { ...(ops.get(key) ?? {}), folder: folder?.key ?? null });
        if (!ops.size) return;
        void send([...ops].map(([k, set]) => ({ op: "update_board", key: k, set })),
          folderChanged ? (folder ? `Moved ${me?.name ?? key} into ${folder.name}` : `Took ${me?.name ?? key} out of its folder`) : `Moved ${me?.name ?? key} in the rail`);
      };
      const onEnd = () => { dragged = null; clear(); };
      const onKey = (e: KeyboardEvent) => {
        if (!e.altKey || !e.shiftKey || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
        const link = (e.target as Element | null)?.closest(".fx-rail-link") ?? null;
        const key = keyOfLink(link);
        const group = link?.closest(".fx-rail-group");
        if (!key || !group || !spot({ target: link, clientY: 0 })) return;
        e.preventDefault();
        e.stopPropagation();
        const links = [...group.querySelectorAll(".fx-rail-link")];
        const down = e.key === "ArrowDown";
        const other = links[links.indexOf(link!) + (down ? 1 : -1)];
        if (!other) return;
        dragged = key;
        onDrop({ target: other, clientY: down ? Infinity : -Infinity, preventDefault: () => {} });
      };
      // A normal swipe scrolls. A press held in place starts a move, using the same targets as a pointer.
      let hold: ReturnType<typeof setTimeout> | null = null;
      const cancelHold = () => { if (hold) clearTimeout(hold); hold = null; };
      const stopTouch = () => { cancelHold(); onEnd(); };
      const touchStart = (e: TouchEvent) => {
        stopTouch();
        const link = (e.target as Element | null)?.closest(".fx-rail-link") ?? null;
        const key = keyOfLink(link);
        if (!key || e.touches.length !== 1) return;
        hold = setTimeout(() => {
          dragged = key;
          link?.closest(".fx-rail-row")?.setAttribute("data-drop", "moving");
        }, 360);
      };
      const touch = (e: TouchEvent) => {
        cancelHold();
        if (!dragged) return;
        const point = e.changedTouches[0];
        if (!point || e.touches.length > 1) return stopTouch();
        e.preventDefault();
        const target = document.elementFromPoint(point.clientX, point.clientY);
        const pointEvent = { target, clientY: point.clientY, preventDefault: () => {} };
        if (e.type === "touchend") onDrop(pointEvent);
        else onOver(pointEvent);
      };
      const context = (e: Event) => { if (dragged) e.preventDefault(); };
      rail.addEventListener("keydown", onKey, true);
      rail.addEventListener("touchstart", touchStart, { passive: true });
      rail.addEventListener("touchmove", touch, { passive: false });
      rail.addEventListener("touchend", touch, { passive: false });
      rail.addEventListener("touchcancel", stopTouch);
      rail.addEventListener("contextmenu", context);
      rail.addEventListener("dragstart", onStart);
      rail.addEventListener("dragover", onOver);
      rail.addEventListener("drop", onDrop);
      rail.addEventListener("dragend", onEnd);
      return () => {
        stopTouch();
        rail.removeEventListener("keydown", onKey, true);
        rail.removeEventListener("touchstart", touchStart);
        rail.removeEventListener("touchmove", touch);
        rail.removeEventListener("touchend", touch);
        rail.removeEventListener("touchcancel", stopTouch);
        rail.removeEventListener("contextmenu", context);
        rail.removeEventListener("dragstart", onStart);
        rail.removeEventListener("dragover", onOver);
        rail.removeEventListener("drop", onDrop);
        rail.removeEventListener("dragend", onEnd);
      };
    });
    return () => cleanup.forEach((dispose) => dispose());
  }, [enabled]);
}
