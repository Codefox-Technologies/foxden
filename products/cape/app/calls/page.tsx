import { requirePageUser } from "@/lib/auth/require-page-user";
import { canLead } from "@/lib/auth/roles";
import CallsList from "./CallsList";

export const metadata = { title: "Calls" };
export default async function CallsPage() {
  const user = await requirePageUser("/calls");
  // Review F5 (M6): a lead sees every call too (`visibleSql`), so is not told these are the calls they took.
  return <CallsList seesAll={canLead(user)} />;
}
