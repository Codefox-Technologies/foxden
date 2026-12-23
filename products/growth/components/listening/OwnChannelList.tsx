"use client";

import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { Link } from "@/packages/brand/react/Link";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SourceMark } from "./ItemFace";
import type { OwnChannel } from "@/lib/listening/own";
import { OWN_WORDS } from "@/lib/listening/own/words";
import { OwnReadingSwitch } from "./OwnReadingSwitch";

const TONE = { reading: "success", off: "neutral", needs_permission: "warning", cannot_read: "neutral", broken: "danger", failing: "warning", ok: "success" } as const;
const CHIP = { reading: "Reading", off: "Off", needs_permission: "Needs permission", cannot_read: "Not read", broken: "Needs reconnecting", failing: "Not answering", ok: "Reading" } as const;

function fix(c: Pick<OwnChannel, "state" | "words">) {
  if (c.state === "needs_permission" && c.words === OWN_WORDS.metaPermissions) return { href: "/settings/connections#posting", words: "Posting service" };
  if (c.state === "needs_permission" || c.state === "broken") return { href: "/social/accounts", words: "Reconnect" };
  return null;
}

export function OwnChannelList({ channels, manager }: { channels: ReadonlyArray<Omit<OwnChannel, "lastReadAt"> & { lastReadAt: string | null }>; manager: boolean }) {
  const showSwitch = (c: (typeof channels)[number]) => manager && (c.on || !["cannot_read", "broken", "needs_permission"].includes(c.state));
  const read = channels.filter((c) => c.state !== "cannot_read" || showSwitch(c));
  const notRead = channels.filter((c) => c.state === "cannot_read" && !showSwitch(c));
  return (
    <>
    <List label={OWN_WORDS.title}>
      {read.map((c) => {
        const mend = fix(c);
        return (
          <ListItem
            key={c.accountId}
            lead={<SourceMark source={c.network} network={c.network} size="row" />}
            title={c.handle}
            sub={
              <span className="growth-own-sub">
                <span>{c.words}</span>
                {c.network === "x" && c.route === "service" ? <span>Check your posting plan first. Reading X can use a paid allowance.</span> : null}
                {c.capabilities?.length ? <span>Available with permission: {c.capabilities.join(", ")}.</span> : null}
                {c.state === "reading" ? (
                  <span className="growth-muted">
                    {OWN_WORDS.every(c.everyMinutes)}
                    {c.lastReadAt ? (
                      <>
                        {", "}
                        {OWN_WORDS.lastRead.toLowerCase()} <LocalTime at={c.lastReadAt} format="relative" />
                      </>
                    ) : `, ${OWN_WORDS.neverRead.toLowerCase()}`}
                  </span>
                ) : null}
              </span>
            }
            trail={
              <span className="growth-own-trail">
                {/* Reading, with a manager's switch beside it, needs no chip: the switch says it. */}
                {manager && c.state === "reading" ? null : (
                  <Chip size="sm" tone={TONE[c.state]}>
                    {CHIP[c.state]}
                  </Chip>
                )}
                {mend ? (
                  <Link asChild>
                    <NextLink href={mend.href}>{mend.words}</NextLink>
                  </Link>
                ) : null}
                {showSwitch(c) ? <OwnReadingSwitch accountId={c.accountId} handle={c.handle} on={c.on} /> : null}
              </span>
            }
          />
        );
      })}
    </List>
    {notRead.length ? (
      <p className="growth-own-not-read">
        <span className="growth-muted">{OWN_WORDS.notReadHere}</span>
        {notRead.map((c) => (
          <span key={c.accountId} className="growth-own-not-read-one">
            <SourceMark source={c.network} network={c.network} size="row" />
            {c.handle}
          </span>
        ))}
      </p>
    ) : null}
    </>
  );
}
