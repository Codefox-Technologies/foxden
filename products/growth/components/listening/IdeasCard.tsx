import NextLink from "next/link";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Icon } from "@/packages/brand/react/icons";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { IDEA_COPY } from "@/lib/listening/idea-words";
import { listIdeas } from "@/lib/listening/ideas";
import { ItemFace } from "./ItemFace";
import "./ideas.css";

/** Those not yet drafted from first; `list_ideas` answers every one. */
const SHOWN = 6;

export async function IdeasCard({ user, canDraft }: { user: User; canDraft: boolean }) {
  const all = await listIdeas(getDb(), user, { limit: 50 });
  if (!all.length) return null;
  const ideas = [...all.filter((i) => !i.usedAt), ...all.filter((i) => i.usedAt)];
  const shown = ideas.slice(0, SHOWN);
  return (
    <section className="growth-ideas" aria-labelledby="growth-ideas-title">
      <SectionHead id="growth-ideas-title" title={IDEA_COPY.cardTitle} count={ideas.length} aside={IDEA_COPY.cardAside} />
      <ul className="growth-ideas-list" aria-label={IDEA_COPY.cardTitle}>
        {shown.map((i) => {
          const who = i.author ?? "Someone";
          return (
            <li key={i.itemId} className="growth-ideas-row">
              <ItemFace who={who} person={i.person} hueKey={i.itemId} source={i.source} network={i.network} />
              <div className="growth-ideas-text">
                <NextLink className="growth-ideas-words" href={`/inbox?open=${i.itemId}`}>
                  {i.words ?? i.heading ?? ""}
                </NextLink>
                <span className="growth-ideas-meta">
                  {`${who}, ${i.sourceLabel}`}
                  {i.usedAt ? (
                    <Chip size="sm" tone="quiet">
                      {IDEA_COPY.drafted}
                    </Chip>
                  ) : null}
                </span>
                <span className="growth-ideas-note">
                  <Icon name="bookmark" size={12} aria-hidden="true" />
                  {i.note ? `${IDEA_COPY.savedBy(i.savedBy)}: ${i.note}` : IDEA_COPY.savedBy(i.savedBy)}
                </span>
              </div>
              {canDraft ? (
                <NextLink className={buttonClass({ variant: "secondary", size: "sm" })} href={`/studio?material=${encodeURIComponent(i.materialId)}`} aria-label={`${IDEA_COPY.draftFrom}: ${who}`}>
                  {IDEA_COPY.draftFrom}
                </NextLink>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
