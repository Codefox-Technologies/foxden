"use client";

import { useEffect, useRef, useState } from "react";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import { dropTargetForExternal } from "@atlaskit/pragmatic-drag-and-drop/adapter/drop-target-for-external";
import { monitorForExternal } from "@atlaskit/pragmatic-drag-and-drop/adapter/monitor-for-external";
import { containsFiles } from "@atlaskit/pragmatic-drag-and-drop/utils/contains-files";
import { getFiles } from "@atlaskit/pragmatic-drag-and-drop/utils/get-files";

/**
 * `ready` from the moment files are dragged anywhere over the page, so the zone shows before the pointer gets
 * there; `over` while they are over it, without flicker over its children.
 */
export function useFileDrop(enabled: boolean, onFiles: (files: File[]) => void) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [ready, setReady] = useState(false);
  const [over, setOver] = useState(false);
  const take = useRef(onFiles);
  take.current = onFiles;
  useEffect(() => {
    if (!el || !enabled) return;
    return combine(
      monitorForExternal({ canMonitor: containsFiles, onDragStart: () => setReady(true), onDrop: () => { setReady(false); setOver(false); } }),
      dropTargetForExternal({
        element: el, canDrop: containsFiles,
        onDragEnter: () => setOver(true), onDragLeave: () => setOver(false),
        onDrop: ({ source }) => { setOver(false); const files = getFiles({ source }); if (files.length) take.current(files); },
      }),
    );
  }, [el, enabled]);
  return { ref: setEl, ready, over };
}
