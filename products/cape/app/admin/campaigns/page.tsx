import { requireManagerPage } from "@/lib/auth/page-roles";
import Campaigns from "./Campaigns";
export const metadata = { title: "Campaigns" };
export default async function Page() {
  await requireManagerPage("/admin/campaigns");
  return <Campaigns />;
}
