/**
 * The `user_data` a new environment boots with: the automated version of
 * how our own estate is set up (canon §5.3: "cloud-init + compose"). It does
 * exactly what `foxden init` cannot do for itself: create the `deploy` user
 * init will log in as, with the operator's key and passwordless sudo, and
 * install the SSH host key the provisioner generated so the first `--host`
 * call verifies the box instead of trusting it. Docker, ufw and everything
 * below `/opt` stay init's job: nothing is duplicated here.
 */

export interface CloudInitInput {
  /** The public key `foxden --host deploy@…` will present. */
  authorizedKey: string;
  /** An ed25519 host keypair the provisioner generated, so it knows the box's fingerprint before the box exists. */
  hostKey: { private: string; public: string };
  /** What a cloud's own image needs undone on first boot (Oracle's iptables), as argv lists: never shell text. */
  runcmd?: ReadonlyArray<ReadonlyArray<string>>;
}

export const DEPLOY_USER = "deploy";

/** YAML block scalar: every line indented under the key, none re-parsed. */
function block(text: string, indent: string): string {
  return text
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => `${indent}${line}`)
    .join("\n");
}

export function renderCloudInit(input: CloudInitInput): string {
  return [
    "#cloud-config",
    "users:",
    `  - name: ${DEPLOY_USER}`,
    "    groups: [sudo]",
    "    shell: /bin/bash",
    "    sudo: ALL=(ALL) NOPASSWD:ALL",
    "    lock_passwd: true",
    "    ssh_authorized_keys:",
    // Quoted: a key's comment is free text, and "work: laptop" unquoted is a YAML mapping, not a key.
    `      - ${JSON.stringify(input.authorizedKey.trim())}`,
    "ssh_pwauth: false",
    "disable_root: true",
    "ssh_keys:",
    "  ed25519_private: |",
    block(input.hostKey.private, "    "),
    `  ed25519_public: ${input.hostKey.public.trim()}`,
    "package_update: true",
    // A JSON array is a YAML flow sequence, and cloud-init runs a list entry as argv, not through a shell.
    ...(input.runcmd && input.runcmd.length > 0 ? ["runcmd:", ...input.runcmd.map((argv) => `  - ${JSON.stringify(argv)}`)] : []),
    "",
  ].join("\n");
}
