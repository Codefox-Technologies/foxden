import { notFound } from "next/navigation";

/**
 * Any address under /portal that is not a portal screen, so it gets the portal's own not-found, after
 * sign-in.
 */
export default function PortalMissingPage(): never {
  notFound();
}
