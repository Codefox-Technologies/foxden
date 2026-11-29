import { BASE_PATH } from "@codefox/shared/http/base-path.ts";

/**
 * The signing page of one recipient, on this app: `/sign/<token>`, under the base path
 * when there is one. Never `withBasePath("/sign/...")`: in the playground Corsac's base
 * path is `/sign` too, so that path already looks prefixed and comes back bare, and the
 * link answers 404 (`/sign/<token>` instead of `/sign/sign/<token>`).
 */
export function signingHref(token: string, base: string = BASE_PATH): string {
  return `${base}/sign/${token}`;
}
