import { RightsPage } from "./[token]/RightsPage";
export const dynamic = "force-dynamic";

// Reload target: the client shell replaceStates every /rights/{token} visit to
// the tokenless /rights, so a reload lands here and the token comes back from
// sessionStorage["pampas:rights"].
export default function RightsReloadPage() {
  return (
    <main className="m-auto w-full max-w-2xl">
      <RightsPage />
    </main>
  );
}
