/**
 * `Facts` for the doctor check tests: a box that answered nothing (every probe null, nothing
 * installed), which each test overrides with only the fields its check reads.
 */
import type { Facts } from "../../src/commands/doctor/facts.ts";

export const GB = 1024 ** 3;

export function emptyFacts(overrides: Partial<Facts> = {}): Facts {
  return {
    isRoot: false,
    hasAptGet: false,
    dockerVersion: null,
    listeningPorts: [],
    composeContainerNames: [],
    composeProjectLabel: null,
    nproc: null,
    ramBytes: null,
    diskAvailBytes: null,
    envFileExists: false,
    envFileMode: null,
    envValues: {},
    domain: null,
    dnsA: null,
    interfaceAddrs: [],
    publicIp: null,
    lookupPerformed: false,
    egressGhcrReachable: false,
    healthResult: null,
    cronContainsBackup: false,
    hostFacts: null,
    botAuthAgeDays: null,
    botAuthFileMissing: false,
    enrichmentProbe: null,
    emailSendingDomain: null,
    emailSpfTxt: null,
    emailDkimTxt: {},
    emailDmarcTxt: null,
    emailResendWebhooks: null,
    ...overrides,
  };
}
