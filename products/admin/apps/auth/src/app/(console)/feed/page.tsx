import { THead, TBody, Tr } from "@brand/react/Table";
import { AppLabel } from "@/components/app-mark";
import { Badge, Card, Disclosure, TableWrap, Td, Th, When } from "@/components/ui";
import { EmptyState } from "@brand/react/feedback";
import { WorkspaceHeader } from "@/components/workspace";
import { peopleManagedLabel } from "@/lib/workspace-products";
import { Person } from "@brand/react/Avatar";
import { requireAdmin } from "@/lib/session";
import { db } from "@/db/client";
import { recentEvents } from "@/modules/feed/service";
import { accessHeardByApp } from "@/modules/feed/sync";
import { installedProducts } from "@/lib/configured-apps";
import { isMirroredApp, readAppMirror } from "@/modules/mirror/service";

export const metadata = { title: "Access changes" };
export const dynamic = "force-dynamic";

/** The newest changes shown on the page; the rest of the feed's last hundred are one click away. */
const SHOWN = 10;

/**
 * The access-change feed, and how far each consumer has read it.
 *
 * This page exists because of the one serious failure mode this architecture
 * has: a product that quietly stops polling. Foxden Admin is never on a
 * product's request path, so a revocation written here has no effect until the
 * product comes and reads it, and if it never comes, the console shows a
 * successful revocation and the user keeps their access indefinitely, with
 * nothing anywhere reporting a problem.
 *
 * The Access changes column is the answer to that, and it is the same answer Products gives under a product's name
 * (`accessHeardByApp`, `modules/feed/sync.ts`): how many of the product's own changes come after the position it
 * says it has read. Only the products installed on this server have a row (`installedProducts`).
 */
export default async function FeedPage() {
  await requireAdmin();
  const [events, mirror] = await Promise.all([
    recentEvents(db, 100),
    Promise.all(installedProducts().filter(isMirroredApp).map((app) => readAppMirror(app))),
  ]);
  const heard = await accessHeardByApp(db, mirror);

  const changes = (rows: typeof events, caption: string) => (
    <TableWrap stack>
      <caption className="sr-only">{caption}</caption>
      <THead>
        <Tr>
          <Th>Change</Th>
          <Th>Person</Th>
          <Th>Product</Th>
          <Th className="fit text-right">When</Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map((event) => (
          <Tr key={event.id}>
            <Td>
              <Badge dot tone={event.kind === "granted" ? "good" : "bad"}>
                {event.kind === "granted" ? "Access given" : REMOVED_WORDS[event.reason ?? ""] ?? "Access removed"}
              </Badge>
            </Td>
            <Td className="text-fg fx-cell-primary">
              <Person name={event.email} />
            </Td>
            <Td>
              <AppLabel appId={event.app} />
            </Td>
            <Td className="fit text-right">
              <When value={event.createdAt} />
            </Td>
          </Tr>
        ))}
      </TBody>
    </TableWrap>
  );

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Access changes" description="Whether each product has read the latest changes." back={{ href: "/products", label: "Products" }} />

      {/* The one line that prevents a mistake: a removal is not felt in a product until it next reads the feed. */}
      <Card title="Each product" subtitle="A product reads changes the next time someone uses it. Until then it keeps the access it last heard about.">
        {mirror.length === 0 ? <EmptyState bare>No product is installed on this server yet.</EmptyState> : <TableWrap stack>
          <caption className="sr-only">Each product: whether it has read the latest access changes.</caption>
          <THead>
            <Tr>
              <Th>Product</Th>
              <Th>Access changes</Th>
              <Th>Removed access</Th>
              <Th>People</Th>
            </Tr>
          </THead>
          <TBody>
            {mirror.map((app) => {
              const state = heard.get(app.app)!;
              return (
                <Tr key={app.app}>
                  <Td className="fx-cell-primary"><AppLabel appId={app.app} /></Td>
                  <Td>
                    <Badge dot={state.waiting !== null} tone={state.tone} title={state.detail}>{state.label}</Badge>
                  </Td>
                  <Td className="text-muted-fg">{app.enforcement === "enforce" ? "Turned away at once" : app.enforcement ? "Not turned away yet" : "Not said"}</Td>
                  <Td className="text-muted-fg">{peopleManagedLabel(app) ?? "Not said"}</Td>
                </Tr>
              );
            })}
          </TBody>
        </TableWrap>}
      </Card>

      <Card title="Recent changes">
        {events.length === 0 ? (
          <EmptyState fox="sniff" bare>
            No access changes yet. They appear here when you give or remove someone&rsquo;s access.
          </EmptyState>
        ) : (
          <>
            {changes(events.slice(0, SHOWN), "Recent access changes, newest first.")}
            {events.length > SHOWN && (
              <Disclosure flush summary="Older changes" hint={`${events.length - SHOWN} more`}>
                {changes(events.slice(SHOWN), "Older access changes, newest first.")}
              </Disclosure>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

/** Why access was taken away, in words. A reason this file has not met reads as plain "Access removed". */
const REMOVED_WORDS: Record<string, string> = {
  grant_revoked: "Access removed",
  grant_expired: "Access ended",
  identity_suspended: "Person suspended",
  identity_deleted: "Person removed",
  app_disabled: "Product switched off",
  org_offboarded: "Company closed",
};
