import { requireManagerPage } from "@/lib/auth/page-roles";
import Transfers from "./Transfers";
export const metadata = { title: "Transfers" };
export default async function Page() {
  await requireManagerPage("/admin/transfers");
  return <Transfers />;
}
