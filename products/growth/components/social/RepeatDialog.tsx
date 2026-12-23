"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { answerOf } from "@/components/shell/answers";
import { HEAD } from "@/lib/brand/head";
import { useRouter } from "next/navigation";
import { Button, Chip } from "@/packages/brand/react/controls";
import { WallTime } from "@/components/social/WallTime";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { NumberInput, Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import type { RepeatEvery } from "@/lib/db/schema/social";
import { repeatDates } from "@/lib/social/repeats-dates";

type Answer = { error?: string; notice?: string };
export type RepeatRun = (id: string, input: { every: string; times: number; firstAt: string; zone: string; version: number; note?: string }) => Promise<Answer>;

const two = (n: number) => String(n).padStart(2, "0");
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Confirm releases every date by the person's one press (a member's asks), each a post of its own. */
export function RepeatDialog({ open, onClose, postId, version, mayRelease, plannedAt, seriesWeekday, linkedin, busy, run }: { open: boolean; onClose: () => void; postId: string; version: number; mayRelease: boolean; plannedAt: string | null; seriesWeekday: number | null; linkedin: boolean; busy: readonly string[]; run: RepeatRun }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [zone, setZone] = useState("UTC");
  const [every, setEvery] = useState<RepeatEvery>("month");
  const [times, setTimes] = useState("6");
  const [wall, setWall] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!open) return;
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const d = plannedAt && new Date(plannedAt).getTime() > Date.now() + 60_000 ? new Date(plannedAt) : new Date(Date.now() + 86_400_000);
    if (!plannedAt) d.setHours(9, 0, 0, 0);
    setWall(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`);
  }, [open, plannedAt]);
  const busyDays = useMemo(() => new Set(busy.map((iso) => { const d = new Date(iso); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; })), [busy]);
  const dates = wall ? repeatDates({ every, times: Number(times), firstDay: wall.slice(0, 10), time: wall.slice(11, 16), zone, seriesWeekday }) : { error: "Choose the first time." };
  const n = "error" in dates ? 0 : dates.length;
  const go = () =>
    start(async () => {
      if ("error" in dates) return;
      const done = await answerOf(run(postId, { every, times: n, firstAt: dates[0]!.toISOString(), zone, version, note: note || undefined }));
      if (done.error) {
        toast(done.error, { tone: "danger" });
        return;
      }
      toast(done.notice ?? "Done.", { tone: "success" });
      onClose();
      router.refresh();
    });
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>Repeat it</DialogTitle>
        <DialogDescription>{mayRelease ? "Each is a post of its own: change one and the others stay as they are. All of them are scheduled now, by you." : `Each is a post of its own, each asking a person who can manage ${HEAD.place} for its date.`}</DialogDescription>
        <div className="growth-stack">
          <Segmented
            label="Every"
            value={every}
            onValueChange={(v) => setEvery(v as RepeatEvery)}
            options={[
              { value: "week", label: "Weekly" },
              { value: "2_weeks", label: "2 weeks" },
              { value: "4_weeks", label: "4 weeks" },
              { value: "month", label: "Monthly" },
              ...(seriesWeekday ? [{ value: "series", label: "Series day" }] : []),
            ]}
          />
          <Field label="How many times in all" hint={`2 to 12, this post the first.${every === "month" ? " Each month on the same date; a 31st takes a shorter month's last day." : ""}`}>
            <NumberInput value={times} onValueChange={setTimes} min={2} max={12} step={1} />
          </Field>
          <Field label="First on" hint={`On your clock (${zone}).`}>
            <WallTime value={wall} onValueChange={setWall} timeZone={zone} />
          </Field>
          {"error" in dates ? (
            <p className="growth-pt-over">{dates.error}</p>
          ) : (
            <ol className="growth-repeat-dates" aria-label="The dates">
              {dates.map((d, i) => {
                const day = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
                return (
                  <li key={d.toISOString()}>
                    <span>
                      {i + 1}. {DOW[d.getDay()]} {d.getDate()} {MON[d.getMonth()]} {d.getFullYear()}, {two(d.getHours())}:{two(d.getMinutes())}
                    </span>
                    {busyDays.has(day) ? <Chip size="sm" tone="warning">Something else goes out that day</Chip> : null}
                  </li>
                );
              })}
            </ol>
          )}
          {linkedin ? <p className="growth-muted">LinkedIn may refuse the same words twice: consider a different first line for each.</p> : null}
          {!mayRelease ? (
            <Field label="A note for the person who decides" hint="Optional.">
              <Textarea value={note} onValueChange={setNote} rows={2} maxLength={1000} />
            </Field>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={pending} disabled={!n} onClick={go}>
            {mayRelease ? `Schedule ${n} posts` : `Ask to schedule ${n} posts`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
