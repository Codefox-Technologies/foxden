import type { AiProviderName } from "./ai-core";

export type SetupState = "ready" | "action" | "waiting";
export interface SetupCheck {
  id: string;
  title: string;
  state: SetupState;
  detail: string;
}

export interface SetupFacts {
  namedAdmin: boolean;
  suiteSignIn: boolean;
  database: "ready" | "missing" | "unreachable";
  capture: "ready" | "busy" | "unreachable" | "simulated";
  firstMeetingId: string | null;
  ai: AiProviderName;
  calendarConnected: boolean;
  membershipUrl: string | null;
  aiUrl: string | null;
}

/** Recomputed from the running install, never from a dismiss/complete flag. */
export function setupChecks(facts: SetupFacts): SetupCheck[] {
  return [
    {
      id: "identity",
      title: "Your own sign-in",
      state: facts.namedAdmin ? "ready" : "action",
      detail: facts.namedAdmin
        ? `You are signed in with your own account${facts.suiteSignIn ? " through Codefox Admin" : ""}, and you can manage Arctic.`
        : "This workspace is using shared server access. Configure personal sign-in before inviting your team. The server password does not create a personal account.",
    },
    {
      id: "database",
      title: "Saved meetings",
      state: facts.database === "ready" ? "ready" : "action",
      detail: facts.database === "ready"
        ? "Arctic can read its meeting and transcript tables."
        : facts.database === "missing"
          ? "No persistent database is configured. Ask whoever runs this server to finish the Foxden installation."
          : "Arctic could not read its meeting and transcript tables. Check the database and migrations with Foxden, then check again.",
    },
    {
      id: "capture",
      title: "Meeting service",
      state: facts.capture === "ready" ? "ready" : facts.capture === "busy" ? "waiting" : "action",
      detail: facts.capture === "ready"
        ? "A meeting worker answers its health check and has a free slot. A real meeting is still needed to verify admission, audio and transcription."
        : facts.capture === "busy"
          ? "The meeting service is responding but has no free worker. Finish a meeting or assistant connection, then check again."
          : facts.capture === "simulated"
            ? "This install uses the simulator. Configure the real meeting service before testing capture."
            : "No healthy meeting worker answered. Check the meeting service with Foxden, then check again.",
    },
    {
      id: "meeting",
      title: "First transcript",
      state: facts.firstMeetingId ? "ready" : "waiting",
      detail: facts.firstMeetingId
        ? "One of your completed bot meetings has stored transcript segments. Open it and check the words and speakers before sharing."
        : "Start a short test meeting, admit the assistant if asked, speak, and end the recording. Return here to check for a saved transcript. A green service check alone does not prove this works.",
    },
  ];
}

export function canTestMeeting(facts: SetupFacts): boolean {
  return facts.namedAdmin && facts.database === "ready" && facts.capture === "ready";
}
