"use client";

import { useEffect, useRef, useState } from "react";
import { EyeOff } from "lucide-react";
import { JobTimeline } from "@/packages/brand/react/JobTimeline";
import { LocaleProvider } from "@/packages/brand/react/locale";
import { boardProjectAction } from "@/app/(work)/frame-actions";
import type { BoardProject } from "@/lib/core/projects/projects";
import { ICON_SM } from "@/components/ui/icons";
import { attempt } from "@/lib/ui/attempt";
import { useLive } from "@/lib/ui/live";
import { ledBy, standing } from "@/lib/ui/project-words";

/** Read again shortly after anything on the board changes, so the top never contradicts the rows. */
export function useProject(board: { id: string; key: string }, read: BoardProject): BoardProject {
  const [project, setProject] = useState(read);
  useEffect(() => setProject(read), [read]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const again = () => {
    timer.current ??= setTimeout(() => {
      timer.current = null;
      void attempt(boardProjectAction(board.key)).then((r) => { if (r.ok && r.data) setProject(r.data); });
    }, 500);
  };
  useLive({ onChange: (changes) => { if (changes.some((c) => c.boardId === board.id && c.kind !== "comment_changed")) again(); }, onReload: again }, []);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  return project;
}

/** `onShowPhases`: given while this person has the phases hidden. */
export function ProjectLine({ project: p, onShowPhases }: { project: BoardProject; onShowPhases?: () => void }) {
  const who = ledBy(p.lead, p.client);
  return (
    <p className="sx-bh-project">
      {who && <>{who} <i aria-hidden="true">·</i> </>}
      {/* Kept whole, so a narrow screen wraps before it rather than inside a date. */}
      <span data-late={p.state === "late" || undefined}>{standing(p, p.today)}</span>
      {onShowPhases && p.phases.length > 0 && <> <i aria-hidden="true">·</i> <button type="button" className="sx-bh-phases-show" onClick={onShowPhases}>Show phases</button></>}
    </p>
  );
}

export function PhaseBand({ project: p, onHide }: { project: BoardProject; onHide: () => void }) {
  if (!p.phases.length) return null;
  return (
    <LocaleProvider messages={{ time: { job: "Phase" } }}>
      <div className="sx-phases">
        <JobTimeline label="Phases" today={p.today} jobs={p.phases} />
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm sx-phases-hide" aria-label="Hide phases" onClick={onHide}><EyeOff {...ICON_SM} aria-hidden />Hide</button>
      </div>
    </LocaleProvider>
  );
}
