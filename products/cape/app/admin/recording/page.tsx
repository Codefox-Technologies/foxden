import { requireManagerPage } from "@/lib/auth/page-roles";
import Recording from "./Recording";
export const metadata = { title: "Recording and AI" };
export default async function Page() {
  await requireManagerPage();
  return <Recording />;
}
