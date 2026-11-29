import type { Metadata } from "next";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { AiSessions } from "@/components/settings/AiSessions";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "AI sessions" };

/**
 * Settings, AI sessions (design §6.4, §8.3): each run of work an AI did as you, newest first, and the way to each
 * one's page, where all of it is undone in one action. Everyone has it.
 */
export default async function AiSessionsSettingsPage() {
  const user = await requirePageUser();
  return (
    <SettingsFrame page="ai-sessions" manage={user.role === "admin"} description="Each run of work an AI did as you. Open one to see what it wrote, and to undo all of it in one action.">
      <AiSessions viewer={viewerOf(user)} />
    </SettingsFrame>
  );
}
