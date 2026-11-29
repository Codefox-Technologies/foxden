import { requireManagerPage } from "@/lib/auth/page-roles";
import Fennec from "./Fennec";
export const metadata = { title: "Fennec" };
export default async function Page() {
  await requireManagerPage("/admin/fennec");
  return <Fennec />;
}
