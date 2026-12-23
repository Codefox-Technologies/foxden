import { RecipientShell } from "../RecipientShell";
export const dynamic = "force-dynamic";

// The token is deliberately never read here: it must not appear in the server's HTML or in serialized props.
// The client shell reads it from location.pathname and strips it at once, so a reload lands on the bare /r
// and the token comes back from sessionStorage["pampas:rt"].
export default function HostedRecipientPage() {
  return (
    <main style={{ maxWidth: 680, width: "100%", margin: "auto" }}>
      <RecipientShell />
    </main>
  );
}
