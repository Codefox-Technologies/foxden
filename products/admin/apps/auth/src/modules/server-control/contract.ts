/** Apart from the client, so the form checks and tests load nothing that talks to a socket. */
const CONTROL_READS = ["status", "doctor", "suite", "backups", "links", "services", "config", "updates", "installable", "redirects"] as const;
export type ControlRead = (typeof CONTROL_READS)[number];

export const CONTROL_OPS = ["suite-set", "email-set", "domain-set", "link-set", "config-set", "config-unset", "restart", "update", "update-auto", "backup-run", "people-to-admin", "backup-offsite-set", "backup-offsite-clear", "product-add", "captcha-set", "captcha-clear"] as const;
export type ControlOp = (typeof CONTROL_OPS)[number];
