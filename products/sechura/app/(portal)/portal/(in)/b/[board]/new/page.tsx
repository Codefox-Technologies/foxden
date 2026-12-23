import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { portalWeekStart } from "@/lib/portal/auth/page";
import { WeekStartProvider } from "@/components/ui/WeekStart";
import { portalRequestForm } from "@/lib/portal/views";
import { portalContext } from "../../../../_ui/context";
import { RequestForm } from "../../../../_ui/request-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Raise a request" };

/** 404 when the board takes no requests from this client. */
export default async function RequestPage({ params }: { params: Promise<{ board: string }> }) {
  const { actor } = await portalContext();
  const shape = await portalRequestForm(actor, (await params).board);
  if (!shape) notFound();
  const weekStart = await portalWeekStart(actor);
  return (
    <div className="px-form-card">
      <nav className="px-crumbs" aria-label="Breadcrumb"><Link href={`/portal/b/${shape.board.id}`}>{shape.board.name}</Link><span aria-hidden="true">/</span><span>New request</span></nav>
      <header style={{ marginBottom: 20 }}>
        <h1 className="px-title">{shape.form.heading || "Raise a request"}</h1>
        {shape.form.intro && <p className="px-lede">{shape.form.intro}</p>}
      </header>
      <WeekStartProvider value={weekStart}>
        <RequestForm boardId={shape.board.id} boardName={shape.board.name} form={shape.form} fields={shape.fields} />
      </WeekStartProvider>
    </div>
  );
}
