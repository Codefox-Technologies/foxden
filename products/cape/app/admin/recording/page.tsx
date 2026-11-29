import { requireManagerPage } from "@/lib/auth/page-roles";
import Recording from "./Recording";
export const metadata = { title: "Recording" };
export default async function Page() {
  await requireManagerPage("/admin/recording");
  return <Recording />;
}
