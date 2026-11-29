"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import type { PaletteCommand } from "@/packages/brand/react/CommandPalette";
import { ignoresBareKey } from "@/packages/brand/react/keys";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { useKeydown } from "@/packages/brand/react/use-keydown";
import { BriefcaseIcon, HistoryIcon, LinkIcon, MoveIcon, PageIcon, PdfIcon, PencilIcon, PlusIcon, ShareIcon, StarIcon, TrashIcon } from "@/components/icons";
import { pressPageAction, requestPageAction, SCREEN_GROUP, setScreenCommands } from "./page-commands";
import { createUntitledPageAction } from "./quick-actions";

/**
 * A screen's actions as keys and palette rows. On a page: S share, E export to PDF, A add to a room,
 * H history, N a new page beside this one, R rename, M move, D duplicate, L copy its link; favourite and Move to trash in the
 * palette only (F would fire as someone types "fox" for the fox's run). In a space: N a new page at its top. Each key presses the control a click would
 * (`pressPageAction`), so a row is offered only where its control is drawn; bare keys stand down while
 * the person is typing, in the editor, a field or on the page's title, where ⌘K still reaches them all. Help and the sheet list the keys
 * this registers, so they name only what works on the screen (`screenShortcuts`).
 */

/**
 * Focus on something a person edits by typing into it, which is not a field yet: the page's title (`data-editable`,
 * PageControls.tsx), where it rests after a rename or an Undo. Keys there are meant as words, so none of a page's
 * letters fires.
 */
const onEditable = (target: EventTarget | null): boolean => target instanceof Element && target.closest("[data-editable]") !== null;

type Action = { key?: string; id: string; label: string; icon: ReactNode; search?: string[]; run: () => void; control?: string; edit?: boolean };

export type PageKeysProps =
  | { screen: "page"; pageId: string; spaceId: string; parentId: string | null; canEdit: boolean; favourite: boolean }
  | { screen: "space"; spaceId: string; spaceName: string; canEdit: boolean };

export function PageKeys(props: PageKeysProps) {
  const router = useRouter();
  const making = useRef(false);

  const newPage = (spaceId: string, parentId: string | null) => {
    if (making.current) return;
    making.current = true;
    void createUntitledPageAction(spaceId, parentId)
      .then((result) => {
        if (result.error || !result.id) return void toast(result.error ?? "Could not make the page.", { tone: "danger" });
        router.push(`/p/${result.id}?new=1`);
      })
      // Offline or a 500: the key and the palette row say so as the button would.
      .catch((err: unknown) => void toastError("Could not make the page.", err))
      .finally(() => (making.current = false));
  };

  const actions = useMemo<Action[]>(() => {
    if (props.screen === "space") {
      return props.canEdit ? [{ key: "n", id: "new", label: `New page in ${props.spaceName}`, icon: <PlusIcon />, search: ["create add write"], run: () => newPage(props.spaceId, null) }] : [];
    }
    const { pageId, spaceId, parentId, favourite } = props;
    const press = (name: string) => () => void pressPageAction(name);
    return [
      { key: "s", id: "share", control: "share", label: "Share this page", icon: <ShareIcon />, search: ["link send invite colleague outside"], run: press("share") },
      { key: "e", id: "export", control: "export", label: "Export this page to PDF", icon: <PdfIcon />, search: ["pdf print download"], run: press("export") },
      { key: "a", id: "room", control: "room", label: "Add this page to a room", icon: <BriefcaseIcon />, search: ["data room publish deal"], run: press("room") },
      { key: "h", id: "history", label: "This page's history", icon: <HistoryIcon />, search: ["versions compare restore changes"], run: () => router.push(`/p/${pageId}/history`) },
      { key: "n", id: "new", edit: true, label: "New page beside this one", icon: <PlusIcon />, search: ["create add write sibling here"], run: () => newPage(spaceId, parentId) },
      { key: "r", id: "rename", edit: true, label: "Rename this page", icon: <PencilIcon />, search: ["title"], run: () => requestPageAction("rename") },
      { key: "m", id: "move", edit: true, label: "Move this page", icon: <MoveIcon />, search: ["parent folder space"], run: () => requestPageAction("move") },
      { key: "d", id: "duplicate", edit: true, label: "Duplicate this page", icon: <PageIcon />, search: ["copy clone again"], run: () => requestPageAction("duplicate") },
      { key: "l", id: "copy-link", label: "Copy this page's link", icon: <LinkIcon />, search: ["address url share"], run: () => requestPageAction("copy-link") },
      { id: "favourite", control: "favourite", label: favourite ? "Remove this page from favourites" : "Add this page to favourites", icon: <StarIcon filled={favourite} />, search: ["star"], run: press("favourite") },
      { id: "trash", edit: true, label: "Move this page to the trash", icon: <TrashIcon size={16} />, search: ["delete remove"], run: () => requestPageAction("trash") },
    ];
  }, [props.screen, props.screen === "page" ? props.pageId : props.spaceId, props.canEdit, props.screen === "page" && props.favourite]); // eslint-disable-line react-hooks/exhaustive-deps

  // What is offered: an editor's actions to an editor, and a control's only where it is drawn, which the
  // effect can see (it runs once the page's controls are in the document).
  const offered = useRef<Action[]>([]);
  useEffect(() => {
    const canEdit = props.canEdit;
    offered.current = actions.filter((a) => (a.edit ? canEdit : !a.control || document.querySelector(`[data-page-action="${a.control}"]`)));
    const commands: PaletteCommand[] = offered.current.map((a) => ({
      id: `screen:${a.id}`,
      group: SCREEN_GROUP,
      label: a.label,
      icon: a.icon,
      search: a.search,
      keys: a.key ? [a.key.toUpperCase()] : undefined,
      run: a.run,
    }));
    return setScreenCommands(commands);
  }, [actions]); // eslint-disable-line react-hooks/exhaustive-deps

  useKeydown((event) => {
    if (event.repeat || event.shiftKey || ignoresBareKey(event) || onEditable(event.target)) return;
    const action = offered.current.find((a) => a.key === event.key.toLowerCase());
    if (!action) return;
    event.preventDefault();
    action.run();
  });

  return null;
}
