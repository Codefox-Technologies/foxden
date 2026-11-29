import Link from "next/link";
import { recentSessions } from "@/lib/ai-sessions/read";
import { sessionHref } from "@/lib/ai-sessions/words";
import { togetherSettings } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import type { Viewer } from "@/lib/spaces/access";
import { LocalTime } from "@/components/LocalTime";
import { ListBand } from "@/components/shell/ListBand";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Icon } from "@/packages/brand/react/icons";
import { List, ListItem } from "@/packages/brand/react/List";

/**
 * A person's recent AI sessions (design §6.4, §8.3; Settings, AI sessions): which AI, when it last wrote, how many
 * pages it wrote that they can still open, and the way to each session's page, where it is reverted. Before any
 * session of theirs has written something, it says how one comes to be.
 */
export async function AiSessions({ viewer }: { viewer: Viewer }) {
  const sessions = await recentSessions(getDb(), viewer, togetherSettings().aiSessionIdleMs);
  if (!sessions.length) {
    return (
      <section className="lib-section" aria-label="Recent AI sessions">
        <EmptyState title="No AI has written as you yet" hint="When Claude, or another AI you connect, writes pages for you, each run of its work is listed here, with one button that undoes all of it." />
      </section>
    );
  }
  return (
    <section className="lib-section" aria-label="Recent AI sessions">
      <div className="lib-card-list">
        <ListBand label="Recent AI sessions" count={sessions.length} one="session" many="sessions" />
        <List label="Recent AI sessions">
          {sessions.map((s) => (
            <ListItem
              key={s.id}
              asChild
              wrap
              lead={<span className="fx-layout-icon" aria-hidden><Icon name="bot" size={18} /></span>}
              title={s.client ?? "An AI"}
              sub={`Wrote ${s.pages === 1 ? "1 page" : `${s.pages} pages`} you can open`}
              meta={<LocalTime at={s.lastAt} />}
              trail={<span className="fx-layout-icon" aria-hidden><Icon name="chevron-right" /></span>}
            >
              <Link href={sessionHref(s.id)} />
            </ListItem>
          ))}
        </List>
      </div>
    </section>
  );
}
