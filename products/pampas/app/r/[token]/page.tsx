import { RecipientShell } from "../RecipientShell";
export const dynamic = "force-dynamic";

// The [token] segment param is deliberately never read: the token must not
// appear in the SSR HTML or in serialized props (§6's hosted-page rule). The
// client shell reads it from location.pathname and immediately strips it from
// the URL.
export default function HostedRecipientPage() {
  return (
    <main style={{ maxWidth: 680, width: "100%", margin: "auto" }}>
      <RecipientShell />
    </main>
  );
}
