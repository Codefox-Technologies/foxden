import { HEAD } from "@/lib/brand/head";
import NextLink from "next/link";
import { buttonClass } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { List, ListItem } from "@/packages/brand/react/List";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Alert } from "@/packages/brand/react/Notice";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { NETWORKS } from "@/lib/social/networks";
import { listServiceAccounts, SERVICE_REFUSE, serviceNetworks } from "@/lib/social/service-accounts";
import { SERVICE_ROUTES } from "@/lib/social/routes/service";
import { SERVICES } from "@/lib/social/services";
import { addServiceAccountsAction, serviceConnectAction } from "./actions";
import { PagesChooser } from "./PagesChooser";
import { ConnectAtService } from "./ConnectAtService";
import { NetworkMark } from "@/components/moments/NetworkMarks";

/** With `whose=own`, only the accounts in the person's own place at the service. */
export async function ThroughService({ user, whose }: { user: User; whose: "company" | "own" }) {
  const db = getDb();
  const [listed, reach] = await Promise.all([listServiceAccounts(db, user, { whose }), serviceNetworks(db)]);
  const service = reach ? SERVICES[reach.service] : null;
  const name = service?.name ?? "the posting service";
  const fresh = "error" in listed ? [] : listed.accounts.filter((a) => !a.added && a.addable);
  const blocked = "error" in listed ? [] : listed.accounts.filter((a) => !a.addable);
  const added = "error" in listed ? [] : listed.accounts.filter((a) => a.added);
  const pickable = reach && SERVICE_ROUTES[reach.service].connectsOneNetwork ? reach.networks.filter((n) => !n.gap).map((n) => ({ network: n.network, label: n.label })) : null;
  const connect = reach ? <ConnectAtService whose={whose} service={name} serviceId={reach.service} networks={pickable} connect={serviceConnectAction} practice={reach.practice} variant={"error" in listed || listed.accounts.length === 0 ? "primary" : "secondary"} /> : null;
  const own = whose === "own";
  return (
    <UrlDrawer
      closeHref="/social/accounts"
      title={own ? `Your own accounts through ${name}` : `Through ${name}`}
      subtitle={own ? "The ticked ones become yours here: only you publish to them." : "The ticked ones become the company's accounts here."}
    >
      <div className="growth-svc">
        {"error" in listed ? null : connect}
        {"error" in listed && listed.error === SERVICE_REFUSE.noKey ? (
          <EmptyState
            headingLevel={3}
            title="No posting service is chosen"
            hint={`A person who can manage ${HEAD.place} chooses a posting service on Settings, Connections, and pastes its key. The accounts connected there then show here.`}
            action={
              <NextLink className={buttonClass({ variant: "primary" })} href="/settings/connections#posting">
                Choose a posting service
              </NextLink>
            }
          />
        ) : "error" in listed ? (
          <Alert tone="danger" title={`${name}'s accounts could not be read`}>
            {listed.error}
          </Alert>
        ) : (
          <>
            {listed.accounts.length === 0 ? (
              <EmptyState
                headingLevel={3}
                title={own ? `None of your own at ${name} yet` : `No accounts at ${name} yet`}
                hint={own ? `Connect your own on ${name}'s page, then come back here.` : `Connect the company's accounts in ${name}, then come back here. ${service?.ownApp ?? ""}`.trim()}
              />
            ) : fresh.length ? (
              <section aria-labelledby="growth-svc-add">
                <SectionHead id="growth-svc-add" title={own ? "Your accounts to add" : "Accounts to add"} aside={`${fresh.length} at ${name}, not here yet.`} />
                <PagesChooser
                  pages={fresh.map((a) => ({
                    id: a.serviceId,
                    name: a.name,
                    network: a.network,
                    label: `${NETWORKS[a.network].label}, ${a.kind === "page" ? "Page" : "Profile"}${a.needsReconnecting ? `: needs reconnecting at ${name}` : ""}`,
                  }))}
                  connect={addServiceAccountsAction}
                  legend="Accounts"
                  submitLabel="Add the ticked accounts"
                  hidden={{ whose }}
                />
              </section>
            ) : null}
            {blocked.length ? (
              <section aria-labelledby="growth-svc-blocked">
                <SectionHead id="growth-svc-blocked" title="Not offered" aside="These cannot be added from here." />
                <List label="Not offered" className="growth-svc-list">
                  {blocked.map((a) => (
                    <ListItem key={a.serviceId} lead={<NetworkMark channel={a.network} size="lg" />} title={a.name} sub={a.why} wrap />
                  ))}
                </List>
              </section>
            ) : null}
            {added.length ? (
              <section aria-labelledby="growth-svc-added">
                <SectionHead id="growth-svc-added" title="Added already" aside={fresh.length || blocked.length ? `On Social accounts.` : `Every account at ${name} is on Social accounts.`} />
                <List label="Added already" className="growth-svc-list">
                  {added.map((a) => (
                    <ListItem key={a.serviceId} lead={<NetworkMark channel={a.network} size="lg" />} title={a.name} sub={`${NETWORKS[a.network].label} ${a.kind === "page" ? "page" : "profile"}`} />
                  ))}
                </List>
              </section>
            ) : null}
          </>
        )}
      </div>
    </UrlDrawer>
  );
}
