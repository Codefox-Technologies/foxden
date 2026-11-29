import { RecipientShell } from "./RecipientShell";
export const dynamic = "force-dynamic";

// Reload target: the client shell replaceStates every /r/{token} visit to the
// tokenless /r, so a reload lands here and the token comes back from
// sessionStorage["pampas:rt"].
export default function RecipientReloadPage() {
  return (
    <main style={{ maxWidth: 680, width: "100%", margin: "auto" }}>
      <RecipientShell />
    </main>
  );
}
