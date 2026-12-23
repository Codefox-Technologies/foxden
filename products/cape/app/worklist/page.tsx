import { requirePageUser } from "@/lib/auth/require-page-user";
import FollowUps from "./FollowUps";
import { FOLLOW_TABS, type FollowTab } from "./types";

export const metadata = { title: "Follow-ups" };

export default async function FollowUpsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePageUser();
  const { tab, show } = await searchParams;
  const initialTab = FOLLOW_TABS.includes(tab as FollowTab) ? tab as FollowTab : "missed";
  return <FollowUps userId={user.id} initialTab={initialTab} initialShow={typeof show === "string" ? show : "all"} />;
}
