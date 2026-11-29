import { notFound } from "next/navigation";

/**
 * Any address under /portal that is not a portal screen. Without it a mistyped
 * or outdated link fell through to the framework's bare 404, outside the
 * portal's look and with no way back. Here it is the portal's own not-found in
 * its frame, and a signed-out visitor meets the sign-in first, as everywhere in
 * this group.
 */
export default function PortalMissingPage(): never {
  notFound();
}
