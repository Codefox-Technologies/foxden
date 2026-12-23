import NextLink from "next/link";
import { notFound } from "next/navigation";
import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { aiReady } from "@/lib/ai/client";
import { eq } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { getDraft } from "@/lib/studio/drafts";
import { readMaterial } from "@/lib/studio/material/client";
import { screenPresence } from "@/lib/studio/material/screen-presence";
import { placeValues, routineFormChoices } from "@/lib/studio/routine-page";
import { getRoutine, lastRuns, mayStopRoutine, routineSeenByOthers } from "@/lib/studio/routines";
import { ROUTINE_COPY, runWords, whenWords } from "@/lib/studio/words";
import { RoutineActions, RoutineForm, RoutineSwitch } from "@/components/studio/RoutineForm";
import { createRoutineAction, removeRoutineAction, runRoutineAction, searchPagesAction, switchRoutineAction, updateRoutineAction } from "./routines/actions";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { zoneWhole } from "@/components/studio/zone-whole";
import { TimesInTimeline } from "@/components/shell/TimesInTimeline";
import { HEAD } from "@/lib/brand/head";

/**
 * One routine (DESIGN 4.6), or a new one, in a drawer over the studio (`/studio?routine=<id>`, `new` for the form). Its owner sees its form (read only while AI is off), its switch, Run now and Remove, and its
 * last ten runs, each linking to the draft it made. Anyone else sees only its name, its owner and when it runs (the
 * studio review's finding 7); a person who can manage the app may also switch it off or remove it, nothing more.
 */
export async function Routine({ user, id, closeHref }: { user: User; id: string; closeHref: string }) {
  const db = getDb();
  // `new` is the form, for a routine of the viewer's own, only while AI would serve its drafts: no routine has that id.
  if (id === "new") {
    if (!(await aiReady("best"))) return null;
    const choices = await routineFormChoices(db);
    return (
      <UrlDrawer title="New routine" closeHref={closeHref}>
            <RoutineForm
              values={{ name: "", brief: "", kind: "monthly", day: 1, weekday: 1, time: "08:00", titleHas: "", dailyCap: 3, timeZone: null, calls: choices.sources.calls, meetings: choices.sources.meetings, pages: [], start: "", ...placeValues("email", null) }}
              save={createRoutineAction}
              readOnly={false}
              sources={choices.sources}
              starts={choices.starts}
              searchPages={searchPagesAction}
              places={choices.places}
            />
      </UrlDrawer>
    );
  }
  const routine = await getRoutine(db, id);
  if (!routine) notFound();
  if (routine.ownerId !== user.id) {
    const [owner] = await db.select({ name: users.name }).from(users).where(eq(users.id, routine.ownerId)).limit(1);
    const seen = routineSeenByOthers(routine, owner?.name ?? "Someone", user);
    const stop = mayStopRoutine(user, routine);
    return (
      <UrlDrawer title={seen.name} subtitle={`${seen.ownerName}'s routine. ${seen.when}.`} closeHref={closeHref}>
        <div className="growth-actions">
          {stop && routine.on ? <RoutineSwitch on={true} name={seen.name} toggle={switchRoutineAction.bind(null, id)} /> : routine.pausedReason ? <Chip tone="warning">Paused</Chip> : seen.on !== undefined ? <Chip tone={seen.on ? "success" : "quiet"}>{seen.on ? "On" : "Off"}</Chip> : <span />}
          {stop ? <RoutineActions name={seen.name} canRun={false} remove={removeRoutineAction.bind(null, id)} /> : null}
        </div>
        <p className="growth-muted">{stop ? ROUTINE_COPY.othersManager(seen.ownerName) : ROUTINE_COPY.others(seen.ownerName)}</p>
      </UrlDrawer>
    );
  }
  const [ready, runs, choices] = await Promise.all([aiReady("best"), lastRuns(db, id, 10), routineFormChoices(db)]);
  const pages = await Promise.all(
    routine.material.pages.map(async (pageId) => {
      const m = await readMaterial(user, pageId, { presence: await screenPresence() });
      return { value: pageId, label: m && typeof m === "object" ? m.title : "A page in Documents" };
    }),
  );
  const s = routine.schedule;
  return (
    <UrlDrawer title={routine.name} subtitle={zoneWhole(whenWords(s, routine.timeZone))} closeHref={closeHref}>
      <div className="growth-actions">
        {routine.pausedReason ? <Chip tone="warning">Paused</Chip> : ready ? <RoutineSwitch on={routine.on} name={routine.name} toggle={switchRoutineAction.bind(null, id)} /> : <Chip tone="quiet">Paused</Chip>}
        <RoutineActions name={routine.name} canRun={ready} run={runRoutineAction.bind(null, id)} remove={removeRoutineAction.bind(null, id)} />
      </div>
      {routine.pausedReason ? <p className="growth-muted">{ROUTINE_COPY.ownerGone}</p> : !ready ? <p className="growth-muted">{ROUTINE_COPY.pausedOff}</p> : null}
              <RoutineForm
                values={{
                  name: routine.name,
                  brief: routine.brief,
                  kind: s.kind,
                  day: s.kind === "monthly" ? s.day : 1,
                  weekday: s.kind === "weekly" ? s.weekday : 1,
                  time: s.kind === "after_meeting" ? "08:00" : s.time,
                  titleHas: s.kind === "after_meeting" ? s.title_has : "",
                  dailyCap: s.kind === "after_meeting" ? s.daily_cap : 3,
                  timeZone: routine.timeZone,
                  calls: routine.material.calls,
                  meetings: routine.material.meetings,
                  pages,
                  start: routine.startFrom ? (routine.startFrom.kind === "template" ? `template:${routine.startFrom.id}` : `topic:${routine.startFrom.topic_id}`) : "",
                  ...placeValues(routine.makes, routine.place),
                }}
                save={updateRoutineAction.bind(null, id)}
                readOnly={!ready}
                sources={choices.sources}
                starts={choices.starts}
                searchPages={searchPagesAction}
                places={choices.places}
              />
      <section className="growth-routine-section">
            <SectionHead title="Runs" />
              {/* Newest first by day in the routine's own zone, as it runs; the next run, when one is due, heads it as what is ahead. */}
              <TimesInTimeline
                groupBy="day"
                timeZone={routine.timeZone}
                // The head says the routine's zone in words ("New York time"): its times are in it, said once a page.
                zone={false}
                empty="Not run yet."
                events={[
                  ...(routine.on && routine.nextRunAt && ready && !routine.pausedReason ? [{ key: "next", at: routine.nextRunAt, title: "Next run", ahead: true }] : []),
                  ...(await Promise.all(
                    runs.map(async (run) => {
                      const draft = run.draftId ? await getDraft(db, user, run.draftId) : null;
                      return {
                        key: run.id,
                        at: run.startedAt,
                        title: `${runWords(run)}${run.trigger === "person" ? ", asked for" : run.trigger === "meeting" ? ", after a meeting" : ""}`,
                        ...(run.trigger === "person" ? {} : { machine: true, by: HEAD.place }),
                        children: draft ? (
                          <NextLink className="fx-link growth-run-draft" href={`/studio/drafts/${draft.id}`}>
                            The draft
                          </NextLink>
                        ) : undefined,
                      };
                    }),
                  )),
                ]}
              />
              {runs.length === 0 && routine.on && routine.nextRunAt && ready && !routine.pausedReason ? <p className="growth-muted">Not run yet.</p> : null}
      </section>
    </UrlDrawer>
  );
}
