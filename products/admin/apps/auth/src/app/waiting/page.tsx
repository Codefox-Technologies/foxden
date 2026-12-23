import type { ReactNode } from "react";
import { EmptyState } from "@brand/react/feedback";
import { ActionForm } from "@/components/action-form";
import { AppLabel } from "@/components/app-mark";
import { Badge, When } from "@/components/ui";
import { db } from "@/db/client";
import { type About, aboutWaiting, seenOf, SHOWN_AT_ONCE } from "@/modules/suite-waiting/about";
import { waitingFor, WAITS_DAYS, type WaitingRow } from "@/modules/suite-waiting/service";
import { routeName } from "@/suite-mcp/names";
import { ProfileFrame, requireProfile, withFrom } from "../profile/frame";
import { approveWaitingAction, declineWaitingAction } from "./actions";
import { currentDecider } from "./decider";

const TITLE = "Waiting for your OK";
export const metadata = { title: TITLE };
export const dynamic = "force-dynamic";

/**
 * Each call is shown whole, because the click makes exactly that call. An Owner also finds here what an agent
 * with no person behind it asked.
 */
export default async function WaitingPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams;
  const profile = await requireProfile("/waiting", from);
  const by = (await currentDecider())!;
  const { waiting, decided } = await waitingFor(db, by);
  const shown = waiting.slice(0, SHOWN_AT_ONCE);
  const later = waiting.length - shown.length;
  const about = await aboutWaiting(db, shown);
  const asker = (row: WaitingRow) => (row.identityId === by.identityId ? "Your assistant" : row.asker);

  return (
    <ProfileFrame profile={profile} from={from} wide>
      <h2 className="mt-2 text-lg font-semibold tracking-tight text-fg">{TITLE}</h2>
      <p className="mt-1 text-sm text-muted-fg">Nothing here has been sent. Each goes out exactly as shown, once, when you approve it. After {WAITS_DAYS} days it lapses.</p>

      {waiting.length === 0 ? <EmptyState bare>Nothing is waiting for you.</EmptyState> : (
        <ul className="mt-5 divide-y divide-line">
          {shown.map((row) => (
            <li key={row.id} className="py-5">
              <App tool={row.tool} />
              <p className="mt-2 text-sm font-medium text-fg">{asker(row)} wants to {row.does}</p>
              <p className="fx-hint">Asked <When value={row.askedAt} /></p>
              <Details args={row.arguments} about={about.get(row.id) ?? {}} />
              <div className="mt-4 flex flex-wrap gap-3">
                <ActionForm action={approveWaitingAction} submitLabel="Approve and send" tone="primary" size="sm" inline>
                  <input type="hidden" name="id" value={row.id} />
                  <input type="hidden" name="seen" value={seenOf(about.get(row.id))} />
                </ActionForm>
                <ActionForm action={declineWaitingAction} submitLabel="Decline" size="sm" inline>
                  <input type="hidden" name="id" value={row.id} />
                </ActionForm>
              </div>
            </li>
          ))}
        </ul>
      )}
      {later > 0 && <p className="fx-hint">{later} more after these. They come up as you decide the ones above.</p>}

      {decided.length > 0 && <section className="mt-8" aria-label="Decided this week">
        <h2 className="text-sm font-semibold text-fg">Decided this week</h2>
        <ul className="mt-2 divide-y divide-line">
          {decided.map((row) => (
            <li key={row.id} className="py-3 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><App tool={row.tool} /><Outcome row={row} />{row.decidedAt && <span className="fx-hint"><When value={row.decidedAt} /></span>}</div>
              <p className="mt-1 text-fg">{asker(row)} wanted to {row.does}</p>
              {row.status === "failed" && row.answer && <p className="fx-hint wrap-anywhere">{row.answer.slice(0, 300)}</p>}
            </li>
          ))}
        </ul>
      </section>}

      <p className="mt-6"><a className="admin-text-link" href={withFrom("/profile", from)}>Your profile</a></p>
    </ProfileFrame>
  );
}

function App({ tool }: { tool: string }) {
  const route = routeName(tool);
  return route ? <AppLabel appId={route.product.app} className="text-sm" /> : null;
}

function Outcome({ row }: { row: WaitingRow }) {
  if (row.status === "done") return <Badge dot tone="good">Sent</Badge>;
  if (row.status === "declined") return <Badge dot>Declined</Badge>;
  if (row.status === "failed") return <Badge dot tone="bad">Did not go through</Badge>;
  // Taken and never finished: the server stopped in between, or it is being sent this moment.
  return <Badge dot tone="warn">Check the app: it may have gone out</Badge>;
}

/** Never cut: it is what goes out. */
function Details({ args, about }: { args: Record<string, unknown>; about: Record<string, About> }) {
  const shown = Object.entries(args).filter(([key, value]) => !["idempotency_key", "requestId", "confirm"].includes(key) && value !== null && value !== undefined);
  if (shown.length === 0) return null;
  return (
    <dl className="mt-3 grid gap-3 text-sm">
      {shown.map(([key, value]) => (
        <div key={key}>
          <dt className="fx-hint">{label(about[key] ? key.replace(/_?id$/i, "") || "About" : key)}</dt>
          <dd className="max-h-96 overflow-auto whitespace-pre-wrap text-fg wrap-anywhere">{about[key] ? <Thing about={about[key]} id={text(value)} /> : text(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function Thing({ about, id }: { about: About; id: ReactNode }) {
  return <>
    {about.url ? <a className="admin-text-link" href={about.url}>{about.title ?? id}</a> : (about.title ?? id)}
    {about.to.length > 0 && <span className="block text-muted-fg">To {about.to.join(", ")}</span>}
  </>;
}

const label = (key: string) => {
  const words = key.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
function text(value: unknown): ReactNode {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((v) => typeof v !== "object")) return value.join("\n");
  return typeof value === "object" ? JSON.stringify(value, null, 2) : typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
}
