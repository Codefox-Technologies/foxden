import { routeUser } from "@/lib/auth/require";
import { NotFoundBody } from "@/components/shell/NotFoundBody";
import { SignedInChrome } from "@/components/shell/SignedInChrome";

/**
 * One answer for a page that does not exist and one the reader cannot open (§7.5). A signed-in member gets it inside
 * the rail, so a wrong address (`/spaces`, a stale link) keeps every way on, with a search for what they came for;
 * anyone else, a visitor on the rooms host included (it never carries a member's session), gets it alone, with the way
 * to sign in.
 */
export default async function NotFound() {
  const user = await routeUser();
  if (user) {
    return (
      <SignedInChrome user={user}>
        <div className="lib-page lib-not-found">
          <NotFoundBody member />
        </div>
      </SignedInChrome>
    );
  }
  return (
    <main className="fx-screen">
      <section className="fx-card fx-screen-card">
        <NotFoundBody member={false} />
      </section>
    </main>
  );
}
