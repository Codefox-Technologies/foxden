import { cookies } from "next/headers";
import NextLink from "next/link";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { GRANT_COOKIE, openGrant } from "@/lib/social/connect";
import { NETWORKS } from "@/lib/social/networks";
import { connectPagesAction } from "./actions";
import { PagesChooser } from "./PagesChooser";

/** The grant waits ten minutes, sealed to this person, in a cookie only this drawer reads (`?choose=pages`). */
export async function ChoosePages({ userId }: { userId: string }) {
  const grant = openGrant((await cookies()).get(GRANT_COOKIE)?.value, userId);
  const back = (
    <NextLink className={buttonClass({ variant: "primary" })} href="/social/accounts">
      Social accounts
    </NextLink>
  );
  return (
    <UrlDrawer
      title={!grant?.pages.length ? "Choose pages" : grant.net === "meta" ? "Choose Facebook Pages and Instagram accounts" : "Choose LinkedIn pages"}
      subtitle={grant?.pages.length ? "The ticked ones become the company's accounts, connected through your sign-in." : undefined}
      closeHref="/social/accounts"
    >
      {!grant ? (
        <EmptyState bare headingLevel={3} title="Nothing to choose" hint="The sign-in that lists your pages lasts ten minutes. Start it again with Connect an account." action={back} />
      ) : grant.pages.length === 0 ? (
        <EmptyState bare headingLevel={3} title="No pages to post to" hint={`Your ${grant.net === "meta" ? "Facebook" : "LinkedIn"} sign-in manages no page this app may post to.`} action={back} />
      ) : (
        <PagesChooser pages={grant.pages.map((p) => ({ id: p.id, name: p.name, network: p.network, label: NETWORKS[p.network].label }))} connect={connectPagesAction} />
      )}
    </UrlDrawer>
  );
}
