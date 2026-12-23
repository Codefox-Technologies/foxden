"use client";

import NextLink from "next/link";
import { useState } from "react";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { DatePicker, TimeInput } from "@/packages/brand/react/DateField";
import { DialogFooter, Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { NetworkMark, NetworkMarks } from "@/components/moments/NetworkMarks";
import { StateMark } from "@/components/moments/StateMark";
import { PreviewTabs } from "@/components/social/PreviewTabs";
import { onDayAt } from "@/lib/social/calendar-days";
import { zoneDate } from "@/lib/time/zones";
import { channelsOf, seriesLine, stateOf, wallOf, type CalendarEntry } from "./entry";
import { ItemThumb } from "./ItemThumb";

/** The Move form is the way to move without dragging: the keyboard's and a phone's. */
export function ItemDrawer({ entry, zone, pending, accent, logo, onMove, onClose }: {
  entry: CalendarEntry | null;
  zone: string;
  pending: boolean;
  accent: string | null;
  logo: string | null;
  onMove: (entry: CalendarEntry, target: { day: string; time: string }) => void;
  onClose: () => void;
}) {
  return (
    <Drawer open={!!entry} onClose={onClose} className="growth-cal-drawer" aria-label={entry ? entry.title : "Details"}>
      {entry ? <Body entry={entry} zone={zone} pending={pending} accent={accent} logo={logo} onMove={onMove} /> : null}
    </Drawer>
  );
}

function Body({ entry, zone, pending, accent, logo, onMove }: { entry: CalendarEntry; zone: string; pending: boolean; accent: string | null; logo: string | null; onMove: (entry: CalendarEntry, target: { day: string; time: string }) => void }) {
  const wall = wallOf(entry.at, zone);
  const post = entry.face?.post ?? null;
  const isPost = entry.kind === "post";
  const isBlog = entry.kind === "blog_post";
  const out = ["published", "partly_published", "sent", "sending", "publishing"].includes(entry.state);
  const open = isBlog ? "Open the post" : entry.state === "draft" ? "Edit" : entry.state === "waiting" ? "Review it" : out && isPost ? "What it did" : "Open";
  return (
    <>
      <DrawerHeader
        title={entry.title}
        subtitle={
          <span className="growth-cal-drawer-sub">
            <StateMark state={stateOf(entry)} label={entry.words} />
            <span>{onDayAt(zoneDate(new Date(entry.at), zone))}</span>
          </span>
        }
      />
      <div className="growth-cal-drawer-body">
        {seriesLine(entry) ? <p className="growth-cal-drawer-series">{seriesLine(entry)}</p> : null}
        {entry.face?.marks?.length ? <p className="growth-cal-drawer-series">{entry.face.marks.join(". ")}</p> : null}
        {post?.byAssistant ? (
          <p className="growth-muted">
            <Icon name="sparkles" size={12} /> Drafted by your assistant
          </p>
        ) : null}
        {post?.problems.length ? (
          <Alert tone="warning" size="sm" title="Before it goes">
            {post.problems.join(" ")}
          </Alert>
        ) : null}
        {isPost && post && post.previews.length ? (
          <section className="growth-cal-drawer-thing" aria-label="What each account gets">
            <PreviewTabs key={entry.id} previews={post.previews} pictures={post.pictures} logos={{ company: logo, me: null }} />
          </section>
        ) : isBlog ? (
          <figure className="growth-cal-drawer-cover" aria-label="The blog post">
            {entry.face?.picture ? <img src={entry.face.picture} alt="" /> : null}
            {entry.face?.line ? <figcaption>{entry.face.line}</figcaption> : null}
          </figure>
        ) : entry.kind === "campaign" ? (
          <section className="growth-cal-drawer-letter" aria-label="The email">
            <ItemThumb kind="campaign" subject={entry.face?.subject ?? entry.title} accent={accent} className="growth-cal-drawer-mail" />
          </section>
        ) : null}
        {post?.figures.length ? (
          <section className="growth-cal-drawer-figures" aria-label="What it did">
            <h3 className="growth-cal-drawer-h">What it did</h3>
            <ul>
              {post.figures.map((f) => (
                <li key={f.accountId} data-failed={f.failed || undefined}>
                  <NetworkMark channel={f.network} size="md" />
                  <span className="growth-cal-drawer-handle">{f.handle}</span>
                  <b>{f.failed ? "Did not go" : (f.words ?? "Not read yet")}</b>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <dl className="growth-cal-drawer-facts">
          <dt>{isPost || isBlog ? "Where" : "To"}</dt>
          <dd>
            {isPost ? <NetworkMarks channels={channelsOf(entry)} size="sm" /> : null}
            {entry.where}
          </dd>
          {post ? (
            <>
              <dt>As</dt>
              <dd>{post.whose.replace(/^Posted as /, "").replace(/^./, (c) => c.toUpperCase())}</dd>
            </>
          ) : null}
          {entry.kind === "campaign" && entry.face?.subject ? (
            <>
              <dt>Subject</dt>
              <dd>{entry.face.subject}</dd>
            </>
          ) : null}
        </dl>
        {entry.movable ? <MoveForm key={`${entry.id}:${entry.at}`} entry={entry} zone={zone} pending={pending} day={wall.day} time={wall.time} onMove={onMove} /> : null}
      </div>
      <DialogFooter className="growth-cal-drawer-foot">
        {/* Focus lands here when the drawer opens, so the keyboard is in it (the Move form next). */}
        <NextLink className={buttonClass({ variant: "primary" })} href={entry.href} data-autofocus>
          {open}
        </NextLink>
      </DialogFooter>
    </>
  );
}

function MoveForm({ entry, zone, pending, day: startDay, time: startTime, onMove }: { entry: CalendarEntry; zone: string; pending: boolean; day: string; time: string; onMove: (entry: CalendarEntry, target: { day: string; time: string }) => void }) {
  const [day, setDay] = useState(startDay);
  const [time, setTime] = useState(startTime);
  return (
    <form
      className="growth-cal-move"
      aria-label={`Move ${entry.title}`}
      onSubmit={(e) => {
        e.preventDefault();
        onMove(entry, { day, time });
      }}
    >
      <h3 className="growth-cal-drawer-h">Move it</h3>
      <div className="growth-cal-move-fields">
        <DatePicker label="Day" value={day} onValueChange={setDay} size="sm" />
        <TimeInput label={`Time (${zone})`} value={time} onValueChange={setTime} step={5} size="sm" />
        <Button type="submit" size="sm" disabled={pending || !day || !time}>
          Move
        </Button>
      </div>
    </form>
  );
}
