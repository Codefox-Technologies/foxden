import { SectionHead } from "@/packages/brand/react/Frame";
import type { User } from "@/lib/auth/session";
import { canManage } from "@/lib/auth/require";
import type { DbOrTx } from "@/lib/db/client";
import { ownChannels, type OwnChannel } from "@/lib/listening/own";
import { OWN_WORDS } from "@/lib/listening/own/words";
import { OwnChannelList } from "./OwnChannelList";
import "./inbox.css";

/** People's own accounts are not listed: the shared inbox never reads them. */

export const loadOwnChannels = (dbx: DbOrTx) => ownChannels(dbx);

export function OwnChannels({ channels, user }: { channels: readonly OwnChannel[]; user: User }) {
  const manager = canManage(user) && user.kind !== "agent";
  return (
    <section aria-labelledby="sources-own" className="growth-sources-section growth-own">
      <SectionHead id="sources-own" title={OWN_WORDS.title} aside={OWN_WORDS.line} />
      {channels.length === 0 ? (
        <p className="growth-muted">{OWN_WORDS.noAccounts}</p>
      ) : (
        // Drawn in the browser's own part: the library's ListItem reads its trail's words for a tooltip, which a
        // list built on the server would draw differently, and the page would not hydrate cleanly.
        <OwnChannelList channels={channels.map((c) => ({ ...c, lastReadAt: c.lastReadAt ? c.lastReadAt.toISOString() : null }))} manager={manager} />
      )}
    </section>
  );
}
