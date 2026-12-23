import type { ComponentProps, ReactNode } from "react";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { StateShape } from "@/components/moments/StateMark";
import { ReleasePair } from "@/components/review/ReleasePair";
import { HEAD } from "@/lib/brand/head";
import { waitingWords } from "@/lib/outward/words";
import "./review.css";

/** The sparkle is for an agent or a tool. */
export function AskerMark({ agent = true, held = false }: { agent?: boolean; held?: boolean }) {
  return (
    <span className="growth-who" aria-hidden="true">
      <Icon name={held ? "clock" : agent ? "sparkles" : "user-round"} size={12} />
    </span>
  );
}

export const askerOf = (ask: { askedBy: { name: string | null; agent?: boolean } | null; askedAt: Date | string | null; note: string | null }) => ({ by: ask.askedBy, at: ask.askedAt, note: ask.note });

const lower = (s: string) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

/**
 * Put it first in the page's body, so a phone reads it before the thing it releases. Never in an Alert,
 * never with a second release button in the page's head. It draws only: every release keeps its action,
 * its checks and the fingerprint of what the page drew.
 */
export function ReleaseCard({
  asks,
  by,
  at,
  note,
  heldBy,
  release,
  waitingFor,
  title,
  children,
  id = "waiting",
  inList = false,
}: {
  /**
   * One card in a list of them: its Release is the outline button, so the list's view keeps its one
   * primary.
   */
  inList?: boolean;
  /** A sentence after "asks to": "start this audience", "publish version 3". */
  asks?: ReactNode;
  /** Null for an agent that gave no name. */
  by?: { name: string | null; agent?: boolean } | null;
  at?: Date | string | null;
  /** Null where the asker left none. */
  note?: string | null;
  /** A rule that holds it instead of an ask ("its daily entry limit"). */
  heldBy?: string;
  /**
   * Only for a viewer who may release it. Its button always says Release: the act's own name is in what
   * `says` says.
   */
  release?: Omit<ComponentProps<typeof ReleasePair>, "releaseLabel" | "busyLabel"> | null;
  /** What a viewer who cannot release it reads instead of the pair. */
  waitingFor?: ReactNode;
  title?: string;
  children?: ReactNode;
  id?: string;
}) {
  const decide = Boolean(release);
  const agent = !by || by.agent !== false;
  const name = by?.name ?? "An agent";
  return (
    <Card className="growth-release-card" id={id}>
      <CardHeader glyph={<StateShape state="waiting" />} title={title ?? waitingWords(decide)} ruled />
      <CardBody>
        <div className="growth-release-card-body">
          {heldBy || asks ? (
            <p className="growth-review-kicker">
              <AskerMark agent={agent} held={Boolean(heldBy)} />
              {/* One span for the sentence and its time, so on a phone the words wrap beside the mark, never under it. */}
              <span>
                {heldBy ? (
                  <>
                    <b>{`${heldBy.charAt(0).toUpperCase()}${heldBy.slice(1)}`}</b> holds them
                  </>
                ) : (
                  <>
                    <b>{name}</b> asks to {typeof asks === "string" ? lower(asks) : asks}
                  </>
                )}
                {at ? (
                  <>
                    {" "}
                    <span className="growth-review-ago">
                      <LocalTime at={at} format="relative" />
                    </span>
                  </>
                ) : null}
              </span>
            </p>
          ) : null}
          {note ? <p className="growth-release-note">“{note}”</p> : null}
          {children}
          {release ? <ReleasePair {...release} quiet={inList} /> : <p className="growth-release-says">{waitingFor ?? `A person who can manage ${HEAD.place} releases it, or sends it back. Nothing goes before then.`}</p>}
        </div>
      </CardBody>
    </Card>
  );
}
