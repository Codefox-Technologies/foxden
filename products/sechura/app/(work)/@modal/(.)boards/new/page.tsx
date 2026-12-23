import { requirePageActor } from "@/lib/auth/page";
import { newBoardProps } from "../../../boards/new/new-board-data";
import { NewBoardDialog } from "./NewBoardDialog";

export const dynamic = "force-dynamic";

export default async function NewBoardModal() {
  const actor = await requirePageActor("/boards/new");
  return <NewBoardDialog {...await newBoardProps(actor)} />;
}
