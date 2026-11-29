import { requireManagerPage } from "@/lib/auth/page-roles";
import Queue from "./Queue";
export const metadata = { title: "Queue" };
export default async function Page() {
  await requireManagerPage("/admin/queue");
  return <Queue />;
}
