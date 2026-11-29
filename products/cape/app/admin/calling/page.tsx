import { requireManagerPage } from "@/lib/auth/page-roles";
import Calling from "./Calling";
export const metadata = { title: "Calling" };
export default async function Page() {
  await requireManagerPage("/admin/calling");
  return <Calling />;
}
