/**
 * What Growth says about itself: within this app the product's name is written here once. `name` is the product's own
 * word, `fullName` the lockup's word pair (a tab, an installed app, a link's card), and `place` the suite menu's
 * word, which the signed-in screens use. The app's id stays `growth`, and so do its routes, hosts, tool names and
 * environment variables.
 * The name's other rows: `packages/shared/src/apps/registry.ts`, `packages/brand/tokens/products.json` and the brand
 * art scripts, Admin's product guide, sign-in client and mirror (`modules/mirror/service.ts`), and the bug sources.
 */
import { placeName } from "@codefox/shared/apps/places.ts";

const NAME = "Swift";

export const HEAD = {
  name: NAME,
  place: placeName("growth", NAME),
  fullName: `${NAME} Growth`,
  description: "Your audience, emails and subscribe forms, on your own server.",
};
