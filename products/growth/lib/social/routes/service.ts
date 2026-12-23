import type { ServiceId } from "../services";
import { outstand } from "./outstand";
import type { ServiceRoute } from "./service-kit";
import { uploadPost } from "./upload-post";
import { zernio } from "./zernio";

/**
 * A company uses one at a time, and each account keeps which one in its `config`, so an account of a service the
 * company has left is never posted to by another's key.
 */
export const SERVICE_ROUTES: Readonly<Record<ServiceId, ServiceRoute>> = { upload_post: uploadPost, outstand, zernio };

export { KEY_KEEP_MS as SERVICE_KEY_KEEP_MS } from "./service-kit";
