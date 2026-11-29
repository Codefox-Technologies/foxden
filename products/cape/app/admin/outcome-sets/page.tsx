import { requireManagerPage } from "@/lib/auth/page-roles";
import OutcomeSets from "./OutcomeSets";
export const metadata = { title: "Outcome sets" };
export default async function Page() {
  await requireManagerPage("/admin/outcome-sets");
  return <OutcomeSets />;
}
