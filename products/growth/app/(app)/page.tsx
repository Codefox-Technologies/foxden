import type { Metadata } from "next";
import NextLink from "next/link";
import { requirePageUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { HOME_ROWS, WaitingForYou } from "@/components/outward/WaitingForYou";
import { CurrentCampaign, OtherCampaigns } from "@/components/home/Campaigns";
import { Drafts } from "@/components/home/Drafts";
import { loadHome } from "@/components/home/load";
import { OutNext } from "@/components/home/OutNext";
import { AlsoWaiting, Turn } from "@/components/home/Turn";
import { NewCampaign } from "@/components/plans/NewCampaign";
import { PageBody, PageHead } from "@/components/shell/PageHead";
import { headlineOf, leadOf } from "@/lib/home/story";
import { Alert } from "@/packages/brand/react/Notice";
import { StartSteps } from "./StartSteps";
import "@/components/home/home.css";

export const metadata: Metadata = { title: "Home" };
export const dynamic = "force-dynamic";

export default async function HomePage({ searchParams }: { searchParams?: Promise<{ start?: string }> } = {}) {
  const editing = (await searchParams)?.start === "choose";
  const user = await requirePageUser();
  const db = getDb();
  const now = new Date();
  const home = await loadHome(db, user, now);
  const { start, money, people } = home;
  const [current, ...others] = home.campaigns.shown;
  const thisYear = now.getUTCFullYear();
  const week = start.over && leadOf(home.story) !== "quiet" ? headlineOf(home.story, home.contacts) : null;

  return (
    <>
      <PageHead title="Home" actions={current ? <NewCampaign user={user} money={money} people={people} quiet /> : undefined} />
      <PageBody className="growth-home">
        <div className="growth-needs">
          <Turn home={home} />
          <AlsoWaiting home={home} />
          {home.stopped.length ? (
            <Alert tone="warning" title={home.stopped.length === 1 ? "An email stopped by itself" : "Emails that stopped by themselves"}>
              <ul className="growth-notes">
                {home.stopped.map((s) => (
                  <li key={s.id}>
                    <NextLink href={`/campaigns/${s.id}`}>{s.name}</NextLink>{s.words}
                  </li>
                ))}
              </ul>
            </Alert>
          ) : null}
        </div>
        {current ? (
          <CurrentCampaign c={current} money={money} thisYear={thisYear} />
        ) : (
          <section className="growth-first-campaign" aria-labelledby="home-start">
            <h2 id="home-start">What do you want to happen?</h2>
            <p>Make a campaign: say the goal and the days, then gather the emails, posts and pages that get you there. Making one sends nothing.</p>
            <div className="growth-first-campaign-ways">
              <NewCampaign user={user} money={money} people={people} />
              <NextLink className="growth-section-link" href="/campaigns?new=1">
                Or write one email
              </NextLink>
              <NextLink className="growth-section-link" href="/posts/new">
                Or write a post
              </NextLink>
            </div>
          </section>
        )}
        <OtherCampaigns campaigns={others} more={home.campaigns.more} money={money} thisYear={thisYear} />
        {week ? (
          <p className="growth-week">
            Past seven days: {week}. <NextLink href="/results">See results</NextLink>
          </p>
        ) : null}
        {home.next.length ? <OutNext items={home.next} total={home.goingOut} faces={home.faces} now={now} /> : null}
        {!current && home.unfinished.length ? <Drafts items={home.unfinished} faces={home.faces} /> : null}
        {(!start.over || editing) && (
          <div id="first-steps">
            <StartSteps start={start} editing={editing} />
          </div>
        )}
        <WaitingForYou items={home.listed} looks={home.looks} keyHint limit={HOME_ROWS} everyKind />
      </PageBody>
    </>
  );
}
