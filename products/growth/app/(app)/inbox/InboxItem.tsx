import { InboxDrawer } from "@/components/listening/InboxDrawer";
import { ItemBody } from "@/components/listening/ItemBody";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { fennecLinked, fennecMade } from "@/lib/listening/fennec";
import { forgetAs } from "@/lib/listening/forget";
import { getInboxItem } from "@/lib/listening/inbox";
import { postPicture } from "@/lib/listening/post-picture";
import { answerData } from "@/lib/listening/replies";
import { suggestionFor } from "@/lib/listening/suggest";
import { supportLinked } from "@/lib/listening/support";

/** `queue` is the list's order, which J and K walk; `base` the list's own address. Null for an id nobody has. */
export async function InboxItem({ user, id, queue, people, base }: { user: User; id: string; queue: readonly string[]; people: ReadonlyArray<{ id: string; name: string }>; base: string }) {
  const db = getDb();
  const item = await getInboxItem(db, user, id);
  if (!item) return null;
  const [answer, made, picture] = await Promise.all([answerData(db, user, item.id), fennecMade(db, item.fennec), postPicture(db, item.post?.id)]);
  const suggestion = answer?.targets.length ? await suggestionFor(db, user, item.id) : null;
  // Never for a source whose terms bind its words.
  const from = { name: item.termsBound ? "" : (item.author.name ?? item.author.handle ?? ""), termsBound: item.termsBound };
  const w = answer?.waiting;
  return (
    <InboxDrawer
      queue={queue}
      base={base}
      item={{
        id: item.id,
        status: item.status,
        inInbox: item.inInbox,
        assigneeId: item.assignee?.id ?? null,
        forgetAs: forgetAs(item),
        fennec: fennecLinked() ? { leadName: from.name, termsBound: from.termsBound } : null,
        support: supportLinked() && !item.support ? from : null,
        idea: !!item.idea,
        quote: item.quote,
        toStudio: item.toStudio,
        quotable: item.quotable,
      }}
      people={people}
      viewerId={user.id}
      waiting={w ? { replyId: w.reply.id, version: w.reply.version, decide: w.decide, blocked: w.blocked, where: w.where, asker: w.reply.askedBy?.name ?? null } : null}
    >
      <ItemBody item={item} answer={answer} viewerId={user.id} inDrawer fennec={made} suggestion={suggestion} postPicture={picture} />
    </InboxDrawer>
  );
}
