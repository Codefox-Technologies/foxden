/** What an app is called on every screen of the suite: Customers, Forms, Phone (`packages/shared/src/apps/places.ts`).
 * Admin is Admin here: its place there is "Settings", which is a command of foxden's own. A leaf, so both the manifests
 * and the catalogue can read it. */
import { placeOf } from "@codefox/shared/apps/places.ts";

export function plainNameOf(id: string, own: string): string {
  return id === "management" ? own : (placeOf(id)?.name ?? own);
}
