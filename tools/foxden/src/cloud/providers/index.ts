/**
 * Every cloud `foxden cloud` can rent from, in the order it offers them: the
 * ones a stranger can start with a single token first, the four hyperscalers
 * after. Adding one is a file beside this one and a line here; the shared
 * tests in tests/unit/cloud-providers.test.ts then hold it to the contract.
 */
import { aws } from "./aws.ts";
import { azure } from "./azure.ts";
import { digitalocean } from "./digitalocean.ts";
import { gcp } from "./gcp.ts";
import { hetzner } from "./hetzner.ts";
import { linode } from "./linode.ts";
import { oracle } from "./oracle.ts";
import { scaleway } from "./scaleway.ts";
import type { CloudProvider, ProviderId } from "./types.ts";
import { PROVIDER_IDS } from "./types.ts";
import { vultr } from "./vultr.ts";

const BY_ID: Record<ProviderId, CloudProvider> = { hetzner, digitalocean, linode, vultr, scaleway, aws, gcp, azure, oracle };

/** In `PROVIDER_IDS` order. */
export const PROVIDERS: readonly CloudProvider[] = PROVIDER_IDS.map((id) => BY_ID[id]);

/** Providers offered for new installations in the Arctic soft release. */
export const RELEASE_PROVIDERS: readonly CloudProvider[] = [hetzner];

/** The clouds on offer, by name, for a hint that says where a server can be rented. */
export function releaseCloudNames(): string {
  return RELEASE_PROVIDERS.map((p) => p.name).join(", ");
}

/** The provider for an id or a common name for it (`do`, `google`, `oci`, `akamai`); null for anything else. */
export function providerFor(word: string): CloudProvider | null {
  const w = word.trim().toLowerCase();
  const alias: Record<string, ProviderId> = {
    do: "digitalocean",
    "digital-ocean": "digitalocean",
    hcloud: "hetzner",
    akamai: "linode",
    google: "gcp",
    "google-cloud": "gcp",
    gce: "gcp",
    microsoft: "azure",
    oci: "oracle",
    "oracle-cloud": "oracle",
    amazon: "aws",
    ec2: "aws",
    scw: "scaleway",
  };
  const id = (PROVIDER_IDS as readonly string[]).includes(w) ? (w as ProviderId) : alias[w];
  return id === undefined ? null : BY_ID[id];
}
