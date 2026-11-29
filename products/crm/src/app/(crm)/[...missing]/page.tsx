import { notFound } from "next/navigation";

/**
 * Any address inside the CRM that is not a screen (`/sequences/x/y`, a typo, an
 * old link). Without it the address fell through to the framework's bare "404 |
 * This page could not be found", outside the shell and with no way back. Here
 * it is the CRM's own not-found in the shell, and a signed-out visitor meets
 * the sign-in first, as on every page under this layout (Corwin).
 *
 * Every real route still wins: the router prefers a static or a dynamic segment
 * over a catch-all, `/api` and `/portal` have catch-alls of their own, and
 * `missing-routes.test.ts` pins all three.
 */
export default function CrmMissingPage(): never {
  notFound();
}
