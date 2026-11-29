import { RightsPage } from "./RightsPage";
export const dynamic = "force-dynamic";

// The [token] segment param is deliberately never read: the token must not
// appear in the SSR HTML or in serialized props (§6's hosted-page rule). The
// client shell reads it from location.pathname and immediately strips it from
// the URL.
export default function HostedRightsPage() {
  return (
    <main className="m-auto w-full max-w-2xl">
      <RightsPage />
    </main>
  );
}
