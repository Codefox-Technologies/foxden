import { BASE_PATH } from "@codefox/shared/http/base-path.ts";

/**
 * Never `withBasePath("/sign/...")`: on the playground the base path is `/sign` too, so that path already
 * looks prefixed, comes back bare and answers 404.
 */
export function signingHref(token: string, base: string = BASE_PATH): string {
  return `${base}/sign/${token}`;
}
