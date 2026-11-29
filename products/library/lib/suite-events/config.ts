import { adminPeer } from "@/lib/config/env";

/** Where Library's suite events go: Foxden Admin and Library's feed secret, or null while Admin is not connected (then none is written). */
export function suiteEventsConfig(): { origin: string; secret: string } | null {
  return adminPeer();
}
