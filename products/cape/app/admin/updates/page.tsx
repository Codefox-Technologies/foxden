import { requireManagerPage } from "@/lib/auth/page-roles";
import { redirect } from "next/navigation";
import { serverSetupUrl } from "@/lib/config/org";
import Updates from "./Updates";
export const metadata = { title: "Updates" };
export default async function Page() {
  await requireManagerPage("/admin/updates");
  // Connected to Codefox Admin, updates are Admin's (product owner: its console updates and restarts
  // every product from one page), so this section leads there. Running alone, Cape keeps its own panel.
  const setupUrl = serverSetupUrl();
  if (setupUrl) redirect(setupUrl);
  return <Updates />;
}
