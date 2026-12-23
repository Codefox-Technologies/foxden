import { ResumeShell } from "../ResumeShell";
export const dynamic = "force-dynamic";

// The token is deliberately never read here: it must not appear in the server's HTML or in serialized props.
// The client shell reads it from location.pathname and strips it at once, so a reload lands on the bare /e
// and the token comes back from sessionStorage["pampas:rt-resume"].
export default function HostedResumePage() {
  return (
    <main style={{ maxWidth: 680, width: "100%", margin: "auto" }}>
      <ResumeShell />
    </main>
  );
}
