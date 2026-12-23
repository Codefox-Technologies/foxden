import { requirePageActor } from "@/lib/auth/page";
import { newBoardProps } from "./new-board-data";
import { PageHead } from "@/components/shell/PageHead";
import { NewBoardForm } from "./NewBoardForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "New board" };

export default async function NewBoardPage() {
  const actor = await requirePageActor("/boards/new");
  return (
    <div className="wl-page">
      <PageHead title="New board" />
      <div className="sx-nb-card">
        <NewBoardForm {...await newBoardProps(actor)} />
      </div>
    </div>
  );
}
