import { cookies } from "next/headers";
import NextLink from "next/link";
import { redirect } from "next/navigation";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { ChooseAccounts } from "@/components/paid/ChooseAccounts";
import { AD_CHANNEL } from "@/components/paid/marks";
import { getDb } from "@/lib/db/client";
import { GRANT_COOKIE, openGrant } from "@/lib/paid/connect";
import { LIMITS } from "@/lib/paid/platforms/limits";
import { connectChosenAction } from "./actions";

/**
 * Choose accounts (DESIGN 3.6, `?choose=1`), over Ads: the accounts the sign-in that just came back can reach, each with a tick. Connect keeps
 * the ticked ones as the company's, through that sign-in. The sign-in waits ten minutes, sealed to the person who made
 * it; after that, or for anyone else, there is nothing to choose.
 */
export async function Choose({ userId }: { userId: string }) {
  const grant = await openGrant(getDb(), (await cookies()).get(GRANT_COOKIE)?.value ?? null, userId);
  // Nothing in flight: back to Ads, which says so, never a dead page with one way out.
  if (!grant) redirect("/ads?result=ended");
  return (
    <UrlDrawer title="Choose ad accounts" subtitle={`${grant.label}: tick the accounts the company uses.`} closeHref="/ads">
        {!grant.accounts.length ? (
          <EmptyState
            headingLevel={3}
            title="No ad account to choose yet"
            hint={grant.p === "zernio" ? "The Zernio key reaches no ad account on this platform yet. Link the ad account at Zernio, select it on its connection there, then connect again." : "This sign-in reaches no ad account."}
            action={
              <NextLink href="/ads" className={buttonClass({ variant: "primary" })}>
                Back to Ads
              </NextLink>
            }
          />
        ) : (
          <ChooseAccounts
            accounts={grant.accounts.map((a) => ({ remoteId: a.remoteId, name: a.name, platform: LIMITS[a.platform].label, channel: AD_CHANNEL[a.platform], detail: [a.remoteId, a.currency, a.timeZone].filter(Boolean).join(", ") }))}
            practice={grant.p === "practice"}
            via={grant.p === "zernio" ? "Zernio" : undefined}
            action={connectChosenAction}
          />
        )}
    </UrlDrawer>
  );
}
