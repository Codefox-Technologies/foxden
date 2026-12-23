"use client";

import { useEffect, useRef, useState } from "react";
import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Alert } from "@/packages/brand/react/Notice";
import { Loading, Skeleton } from "@/packages/brand/react/Skeleton";
import { autoMatch, canTitle, matchProblem, questionFills, type MatchQuestion } from "@/lib/destinations/sechura-match";
import { humanError } from "@/lib/destinations/words";
import { sechuraBoardAction, sechuraBoardsAction, type SechuraBoardAnswer, type SechuraBoardsAnswer } from "./sechura-actions";

/** What the dialog saves for a Sechura destination, and what still stops it (in words), if anything. */
export type SechuraValue = { boardId: string; titleFieldKey?: string; mapping: Record<string, string>; problem?: string };

const NO_ACCESS = "You do not have access to Work, so you cannot connect a board. Ask a workspace manager to add you there.";
const DOWN = "The Work app did not answer. Close this and try again in a minute.";

export function SechuraFields({ value, onChange, questions, saved }: {
  value: SechuraValue;
  onChange: (next: SechuraValue) => void;
  questions: MatchQuestion[];
  /** Edit mode: the board the destination uses now, by name, whoever connected it. */
  saved?: { boardId: string; boardName: string };
}) {
  const [boards, setBoards] = useState<SechuraBoardsAnswer>();
  const [board, setBoard] = useState<SechuraBoardAnswer>();
  // The matches a saved destination opened with are kept until the person changes the board.
  const keep = useRef(saved?.boardId);

  useEffect(() => {
    let live = true;
    void sechuraBoardsAction().then((b) => { if (live) setBoards(b); }, () => { if (live) setBoards({ state: "unreachable" }); });
    return () => { live = false; };
  }, []);

  const boardId = value.boardId;
  useEffect(() => {
    if (!boardId) return;
    let live = true;
    setBoard(undefined);
    void sechuraBoardAction(boardId).then((b) => {
      if (!live) return;
      setBoard(b);
      if (b.state !== "found") return onChange({ boardId, mapping: {}, problem: b.state === "gone" ? humanError("sechura_board_unavailable") : b.state === "no_access" ? NO_ACCESS : DOWN });
      if (b.blocked.length) return onChange({ boardId, mapping: {}, problem: humanError("sechura_board_blocked") });
      const matches = keep.current === boardId ? { mapping: value.mapping, titleFieldKey: value.titleFieldKey } : autoMatch(b.fields, questions);
      const problem = matchProblem(b.fields, questions, matches);
      onChange({ boardId, ...matches, problem: problem ? humanError(problem) : undefined });
    }, () => { if (live) setBoard({ state: "unreachable" }); });
    return () => { live = false; };
    // Only the board decides: the matches and the questions are read as they are when its fields arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId]);

  if (!boards) return <Loading label="Asking Work for your boards"><Skeleton height={36} /></Loading>;
  if (boards.state === "no_access") return <Alert tone="info" live="off">{NO_ACCESS}</Alert>;
  if (boards.state !== "found") return <Alert tone="warning" live="off">{boards.state === "off" ? humanError("sechura_not_linked") : DOWN}</Alert>;

  const listed = boards.boards.some((b) => b.id === boardId);
  const found = board?.state === "found" ? board : null;
  const set = (matches: { mapping: Record<string, string>; titleFieldKey?: string }) => {
    const problem = found ? matchProblem(found.fields, questions, matches) : null;
    onChange({ boardId, ...matches, problem: problem ? humanError(problem) : undefined });
  };
  const titles = questions.filter((q) => canTitle(q.type));

  return (
    <div className="grid gap-3">
      {saved && !boards.boards.some((b) => b.id === saved.boardId) ? (
        <Alert tone="info" live="off">This destination makes records on {saved.boardName}, a board you cannot add records to. To change it, choose a board you can, or ask someone who can add records to {saved.boardName}.</Alert>
      ) : null}
      <Field label="Board" hint={boards.boards.length === 0 ? "There is no board in Work you can add records to." : "Only boards you can add records to are listed. Each record is made in your name."}>
        <Select value={listed ? boardId : ""} onChange={(event) => { keep.current = undefined; onChange({ boardId: event.target.value, mapping: {}, problem: "Choose a board." }); }}>
          <option value="">Choose a board</option>
          {boards.boards.map((b) => (
            <option key={b.id} value={b.id}>{b.name}</option>
          ))}
        </Select>
      </Field>
      {boardId && listed && !board ? <Loading label="Asking Work for the board's fields"><Skeleton height={36} /></Loading> : null}
      {found && found.blocked.length > 0 ? (
        <Alert tone="danger" live="off">{found.name} requires {found.blocked.join(", ")}, which no form can fill. Make {found.blocked.length === 1 ? "that field" : "those fields"} optional in Work first.</Alert>
      ) : null}
      {found && found.blocked.length === 0 ? (
        <>
          <Field label="Record title" hint="The answer that names each record. Without one, the record is named after the form.">
            <Select value={value.titleFieldKey ?? ""} onChange={(event) => set({ mapping: value.mapping, titleFieldKey: event.target.value || undefined })}>
              <option value="">The form's name</option>
              {titles.map((q) => (
                <option key={q.key} value={q.key}>{q.label}</option>
              ))}
            </Select>
          </Field>
          {found.fields.length > 0 ? (
            <div>
              <p className="fx-label">Fields</p>
              <p className="fx-settings-hint">Each field takes the answer to one question. Answers matched to no field are kept on the record as an update, with a link back to the response.</p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {found.fields.map((f) => {
                  const fitting = questions.filter((q) => questionFills(f.type, q.type));
                  return (
                    <Field key={f.key} label={f.name} required={f.required} optional={!f.required}
                      hint={fitting.length === 0 ? "No question on this form can fill this field." : f.type === "file" ? "Takes the files of an upload question." : undefined}>
                      <Select value={value.mapping[f.key] ?? ""} onChange={(event) => {
                        const next = { ...value.mapping };
                        if (event.target.value) next[f.key] = event.target.value;
                        else delete next[f.key];
                        set({ mapping: next, titleFieldKey: value.titleFieldKey });
                      }}>
                        <option value="">Not matched</option>
                        {fitting.map((q) => (
                          <option key={q.key} value={q.key}>{q.label}</option>
                        ))}
                      </Select>
                    </Field>
                  );
                })}
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
