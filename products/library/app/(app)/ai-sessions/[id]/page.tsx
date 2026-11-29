import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { togetherSettings } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { sessionView } from "@/lib/ai-sessions/read";
import { latestRevert, revertSession, type PageOutcome } from "@/lib/ai-sessions/revert";
import { APPLIED, RETRYABLE } from "@/lib/ai-sessions/words";
import { RevertSession } from "@/components/history/RevertSession";
import { SessionPages, SessionRooms } from "@/components/history/SessionPages";
import { LocalTime } from "@/components/LocalTime";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { KeyFacts } from "@/packages/brand/react/Frame";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

type Props = { params: Promise<{ id: string }> };

export const metadata: Metadata = { title: "AI session" };

/**
 * An AI session's own page (design §6.4): who, which client, when, every page it
 * wrote that the reader can read, and what a revert would do to each (worked out as the revert would, so
 * the page shows exactly what it holds before anyone reverts), or what the reader's revert did. A page
 * they cannot read is not mentioned, and a session none of whose pages they read is a 404, unless it is
 * their own.
 */
export default async function AiSessionPage({ params }: Props) {
  const user = await requirePageUser();
  const viewer = viewerOf(user);
  const person = { ...viewer, kind: user.kind };
  const id = decodeURIComponent((await params).id);
  const view = await sessionView(getDb(), viewer, id, togetherSettings().aiSessionIdleMs);
  if (!view) notFound();
  const { facts, pages } = view;
  const dry = pages.length ? await revertSession(person, { sessionId: id, idempotencyKey: "", dryRun: true }) : null;
  const would = new Map<string, PageOutcome>(dry?.ok ? dry.pages.map((p) => [p.pageId, p]) : []);
  const last = await latestRevert(person, id);
  const did = new Map<string, PageOutcome>((last?.pages ?? []).map((p) => [p.pageId, p]));
  const rooms = dry?.ok ? dry.rooms : [];
  const toDo = [...would.values()].some((p) => APPLIED.has(p.outcome) || RETRYABLE.has(p.outcome)) || rooms.some((r) => r.outcome === "reverted" || r.outcome === "deleted");
  const who = facts.person?.name ?? "Someone";
  return (
    <SettingsFrame page="ai-sessions" manage={user.role === "admin"} crumb={facts.client ? `${facts.client}'s session` : "An AI's session"} description={`One run of work an AI did as ${who}.`}>
      <section className="lib-section" aria-labelledby="session-what">
        <Card>
          <CardHeader
            title={<span id="session-what">{toDo ? "This session can be undone" : last ? "This session was reverted" : "Nothing here to undo"}</span>}
            subtitle={
              <span id="revert-what">
                {toDo
                  ? "A revert puts each page and room back as it was before the session. One someone has changed since is left as it is and listed below. Nothing is forced."
                  : last
                    ? "There is nothing more a revert can do here."
                    : pages.length
                      ? "Nothing this session wrote would change if it were reverted."
                      : "Everything this session wrote is in spaces you cannot open."}
              </span>
            }
            actions={pages.length > 0 && toDo ? <RevertSession sessionId={id} primary label={last ? "Revert again" : "Revert this session"} describedBy="revert-what" /> : undefined}
            ruled
          />
          <CardBody>
            <KeyFacts
              items={[
                { label: "Working as", value: who },
                { label: "AI", value: facts.client ?? "An AI client" },
                { label: "Started", value: <LocalTime at={facts.firstAt} /> },
                { label: "Last wrote", value: <LocalTime at={facts.lastAt} /> },
                { label: "Pages", value: String(pages.length), sub: "that you can open" },
              ]}
            />
          </CardBody>
        </Card>
      </section>
      <section className="lib-section" aria-labelledby="session-pages">
        <h2 id="session-pages">{last ? "What the revert did, and what is left" : "What it wrote, and what a revert would do"}</h2>
        {pages.length ? (
          <div className="lib-card-list">
            <SessionPages pages={pages} would={would} did={did} />
          </div>
        ) : (
          <EmptyState moment="empty" title="No page of it you can open" hint="Everything this session wrote is in spaces you cannot open. Whoever manages those spaces can open this session and revert it there." />
        )}
      </section>
      {rooms.length > 0 && (
        <section className="lib-section" aria-labelledby="session-rooms">
          <h2 id="session-rooms">Rooms it prepared</h2>
          <div className="lib-card-list">
            <SessionRooms rooms={rooms} done={!!last} />
          </div>
        </section>
      )}
    </SettingsFrame>
  );
}
