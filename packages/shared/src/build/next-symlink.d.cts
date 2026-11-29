export const SYMLINK_PEER_PINS: readonly string[];
export const SYMLINK_CORE_PINS: readonly string[];

export interface NextSymlinkConfigOptions {
  dir?: string;
  linkedIn?: string;
  root?: string;
  pins?: readonly string[];
}

export interface NextSymlinkConfig {
  linked: boolean;
  root: string | undefined;
  resolveAlias: Record<string, string>;
  turbopack: { root?: string; resolveAlias?: Record<string, string> };
}

export function nextSymlinkConfig(
  options?: NextSymlinkConfigOptions,
): NextSymlinkConfig;
