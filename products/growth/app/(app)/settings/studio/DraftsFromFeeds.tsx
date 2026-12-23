import { SettingsSection } from "@/components/settings/Section";
import { SettingItem, SettingItems } from "@/components/settings/SettingItem";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { listAccounts } from "@/lib/social/accounts";
import { listPostFeeds } from "@/lib/social/feed-drafts";
import { setBlogSourceAction, setFeedSourceAction } from "./feed-actions";
import { BlogSourceForm } from "./BlogSourceForm";
import { LocalTime } from "@/packages/brand/react/LocalTime";


/** A draft never goes by itself: a person queues or schedules it. */
export async function DraftsFromFeeds({ user }: { user: User }) {
  const db = getDb();
  const [{ blog, feeds }, accounts] = await Promise.all([listPostFeeds(db), listAccounts(db, user, { whose: "company" })]);
  const connected = accounts.filter((a) => a.state !== "disconnected").map((a) => ({ id: a.id, network: a.network, networkLabel: a.networkLabel, handle: a.handle, displayName: a.displayName }));
  const mayChange = canManage(user) && user.kind !== "agent";
  const madeWords = (f: { made: number; lastMadeAt: Date | null }) =>
    f.made ? <>{`Made ${f.made} ${f.made === 1 ? "draft" : "drafts"}`}{f.lastMadeAt ? <>, the last on <LocalTime at={f.lastMadeAt.toISOString()} format="date" /></> : null}.</> : null;
  const made = madeWords(blog);
  return (
    <SettingsSection id="post-drafts" title="Post drafts from your blog and feeds" description="What the blog publishes and the feeds you read can become post drafts. A draft never goes by itself: a person adds it to the queue or schedules it. Feeds are added on Sources.">
        <SettingItems label="Post drafts from your blog and feeds">
          <SettingItem title="Your blog" sub={made ?? "Each new post can become a post draft."}>
            <BlogSourceForm
              initial={{ isOn: blog.isOn, accountIds: blog.accountIds, wordsBefore: blog.wordsBefore, plan: blog.plan, shortOnly: blog.shortOnly }}
              accounts={connected}
              mayChange={mayChange}
              save={setBlogSourceAction}
            />
            {blog.lastNote ? <p className="growth-muted">{blog.lastNote}</p> : null}
          </SettingItem>
          {feeds.map((f) => (
            <SettingItem
              key={f.feed!.id}
              title={f.feed!.title}
              sub={
                <span className="growth-stack-tight">
                  <span>{f.feed!.url}</span>
                  {madeWords(f) ? <span>{madeWords(f)}</span> : null}
                </span>
              }
            >
              <BlogSourceForm feed initial={{ isOn: f.isOn, accountIds: f.accountIds, wordsBefore: f.wordsBefore, plan: f.plan, shortOnly: f.shortOnly, perDay: f.perDay }} accounts={connected} mayChange={mayChange} save={setFeedSourceAction.bind(null, f.feed!.id)} />
              {f.lastNote ? <p className="growth-muted">{f.lastNote}</p> : null}
            </SettingItem>
          ))}
        </SettingItems>
    </SettingsSection>
  );
}
