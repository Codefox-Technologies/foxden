import Link from "next/link";
import { Gauge, User, Users } from "lucide-react";
import { ICON, ICON_SM } from "@/components/ui/icons";
import { requirePageActor } from "@/lib/auth/page";
import { withReadSnapshot } from "@/lib/db/tx";
import { listDashboards } from "@/lib/dashboards/commands";
import { EmptyState } from "@/packages/brand/react/feedback";
import { PageHead } from "@/components/shell/PageHead";
import { NewDashboardForm } from "@/components/dashboards/NewDashboardForm";
import "@/components/dashboards/dashboards.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Dashboards" };

type Item = Awaited<ReturnType<typeof listDashboards>>[number];

function Card({ d }: { d: Item }) {
  return (
    <Link href={`/dashboards/${d.id}`} className="db-card">
      <span className="db-card-icon" aria-hidden><Gauge {...ICON} /></span>
      <span className="db-card-name">{d.name}</span>
      <span className="db-card-meta">
        {d.visibility === "workspace" ? <Users {...ICON_SM} aria-hidden /> : <User {...ICON_SM} aria-hidden />}
        {d.mine ? (d.visibility === "workspace" ? "Shared with the workspace" : "Only you") : `By ${d.ownerName}`}
      </span>
    </Link>
  );
}

export default async function DashboardsPage() {
  const actor = await requirePageActor("/dashboards");
  const list = await withReadSnapshot((tx) => listDashboards(tx, actor));
  const mine = list.filter((d) => d.mine);
  const shared = list.filter((d) => !d.mine);
  return (
    <div className="wl-page sx-dashes">
      <PageHead title="Dashboards" description="Numbers, charts and workload across boards. Everyone sees them over the records they can read." />
      <div className="db-lists">
        <section aria-labelledby="db-yours">
          <h2 id="db-yours" className="db-section">Yours <span className="sx-pane-count">{mine.length}</span></h2>
          <ul className="db-cards">
            <li><NewDashboardForm canShare={actor.principal.kind === "member"} /></li>
            {mine.map((d) => <li key={d.id}><Card d={d} /></li>)}
          </ul>
          {!list.length && <EmptyState bare title="No dashboards yet" hint="Name one in the first card, then add numbers, charts and workload over any boards you can read." />}
        </section>
        {shared.length > 0 && (
          <section aria-labelledby="db-shared">
            <h2 id="db-shared" className="db-section">Shared with the workspace <span className="sx-pane-count">{shared.length}</span></h2>
            <ul className="db-cards">{shared.map((d) => <li key={d.id}><Card d={d} /></li>)}</ul>
          </section>
        )}
      </div>
    </div>
  );
}
