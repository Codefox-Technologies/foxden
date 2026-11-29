import { requireManagerPage } from "@/lib/auth/page-roles";
import DoNotCall from "./DoNotCall";
export const metadata = { title: "Do not call" };
export default async function Page() {
  await requireManagerPage("/admin/do-not-call");
  return <DoNotCall />;
}
