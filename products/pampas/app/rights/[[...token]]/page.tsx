import { RightsPage } from "../RightsPage";
export const dynamic = "force-dynamic";

// The token is deliberately never read here: it must not appear in the server's HTML or in serialized props.
// The client shell reads it from location.pathname and strips it at once, so a reload lands on the bare
// /rights and the token comes back from sessionStorage["pampas:rights"].
export default function HostedRightsPage() {
  return (
    <main className="m-auto w-full max-w-2xl">
      <RightsPage />
    </main>
  );
}
