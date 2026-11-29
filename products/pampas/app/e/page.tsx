import { ResumeShell } from "./ResumeShell";
export const dynamic = "force-dynamic";

// Reload target: the client shell replaceStates every /e/{token} visit to the
// tokenless /e, so a reload lands here and the token comes back from
// sessionStorage["pampas:rt-resume"].
export default function ResumeReloadPage() {
  return (
    <main style={{ maxWidth: 680, width: "100%", margin: "auto" }}>
      <ResumeShell />
    </main>
  );
}
