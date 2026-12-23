import { SERVICES, type ServiceId } from "@/lib/social/services";

/** Fixed service entrances only. A conversation URL may embed a contact id or a signed attachment. */
export const MESSAGE_INBOXES: Readonly<Record<ServiceId, string>> = {
  zernio: SERVICES.zernio.dashboard,
  outstand: SERVICES.outstand.dashboard,
  upload_post: "https://app.upload-post.com/",
};
