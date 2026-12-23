/**
 * Query names that carry a key: a watched address is a public page, never a link with someone's access in it. A name
 * is read whole and in its parts, so access_token and X-Amz-Signature are keys and keyword or postcode are not;
 * `code` counts only alone, so promo_code is a page's own.
 */
const SECRET_PARTS = new Set(["token", "key", "apikey", "secret", "pass", "passwd", "password", "sig", "signature", "auth", "authorization", "session", "sessionid", "sid", "jwt", "credential", "credentials", "otp"]);
export const carriesKey = (name: string): boolean => {
  const parts = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_.-]+/);
  return name.toLowerCase() === "code" || SECRET_PARTS.has(name.toLowerCase()) || parts.some((p) => SECRET_PARTS.has(p));
};
