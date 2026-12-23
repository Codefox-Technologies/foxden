// Types for security-headers.mjs, which stays plain JS so next.config.mjs (no .ts imports) can read it.

export type Framing = "deny" | "sameorigin" | "leave" | { allow: readonly string[] };

export interface SecurityHeaderOptions {
  framing?: Framing;
  permissions?: { camera?: boolean; microphone?: boolean; geolocation?: boolean };
  referrer?: string;
  hsts?: boolean | "this-host";
  hardenedCsp?: boolean;
}

export interface SecurityHeader {
  key: string;
  value: string;
}

export declare const HSTS_VALUE: string;
export declare const HSTS_THIS_HOST_VALUE: string;
export declare function baseSecurityHeaders(options?: SecurityHeaderOptions): SecurityHeader[];
export declare function securityHeaderMap(options?: SecurityHeaderOptions): Record<string, string>;
