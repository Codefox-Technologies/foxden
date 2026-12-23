/** Every product file `foxden install` stages onto a box, embedded in the binary at compile time. `init` used to `curl`
 * these from raw.githubusercontent, then `chmod +x` and root-cron the result. Three faults died with that fetch: the
 * repo is private (404 off a Codefox laptop, and publishing it would publish every product's source and `sales/`); the
 * binary is cosign-signed but the shell it ran as root was not, so anyone who could push the pinned ref: tags are
 * force-pushable: owned every box at the next `init`; and it made a network dependency out of a step needing none.
 * Embedding matches `manifest/load.ts` (decision C3): the bytes come out of the signed artifact, pinned by
 * construction. Nothing secret is embedded: every file is a template, secrets are generated on the box.
 * Adding a file: add the text import, list it in the product's entry; tests/unit/stack-files.test.ts then pins it.
 * Each product's `deploy/shared-db.compose.yml` is its overlay for the box's one Postgres (manifest `stack.boxPostgres`);
 * the server's own three files are embedded in `box-postgres.ts`. */

// --- recall (Arctic) -------------------------------------------------------
import recallCompose from "../../../../products/arctic/docker-compose.yml" with { type: "text" };
import recallSingleBot from "../../../../products/arctic/docker-compose.single-bot.yml" with { type: "text" };
import recallTwoBot from "../../../../products/arctic/docker-compose.two-bot.yml" with { type: "text" };
import recallFleet8 from "../../../../products/arctic/docker-compose.fleet-8.yml" with { type: "text" };
import recallEnvExample from "../../../../products/arctic/.env.prod.example" with { type: "text" };
import recallCaddyfile from "../../../../products/arctic/infra/caddy/Caddyfile" with { type: "text" };
import recallDiskGuard from "../../../../products/arctic/scripts/disk-guard.sh" with { type: "text" };
import recallBackup from "../../../../products/arctic/deploy/backup.sh" with { type: "text" };
import recallRestoreVerify from "../../../../products/arctic/deploy/restore-verify.sh" with { type: "text" };
import recallRestore from "../../../../products/arctic/deploy/restore.sh" with { type: "text" };
import recallBoxOverlay from "../../../../products/arctic/deploy/shared-db.compose.yml" with { type: "text" };

// --- fennec (CRM) ----------------------------------------------------------
import fennecComposeDeploy from "../../../../products/crm/docker-compose.deploy.yml" with { type: "text" };
import fennecEnvExample from "../../../../products/crm/.env.example" with { type: "text" };
import fennecBackup from "../../../../products/crm/deploy/backup.sh" with { type: "text" };
import fennecRestoreVerify from "../../../../products/crm/deploy/restore-verify.sh" with { type: "text" };
import fennecRestore from "../../../../products/crm/deploy/restore.sh" with { type: "text" };
import fennecBoxOverlay from "../../../../products/crm/deploy/shared-db.compose.yml" with { type: "text" };

// --- pampas ----------------------------------------------------------------
import pampasCompose from "../../../../products/pampas/docker-compose.deploy.yml" with { type: "text" };
import pampasEnvExample from "../../../../products/pampas/.env.example" with { type: "text" };
import pampasBackup from "../../../../products/pampas/deploy/backup.sh" with { type: "text" };
import pampasRestoreVerify from "../../../../products/pampas/deploy/restore-verify.sh" with { type: "text" };
import pampasRestore from "../../../../products/pampas/deploy/restore.sh" with { type: "text" };
import pampasBoxOverlay from "../../../../products/pampas/deploy/shared-db.compose.yml" with { type: "text" };

// --- corsac (Sign) ---------------------------------------------------------
import corsacCompose from "../../../../products/corsac/compose.prod.yaml" with { type: "text" };
import corsacEnvExample from "../../../../products/corsac/.env.production.example" with { type: "text" };
import corsacBackup from "../../../../products/corsac/deploy/backup.sh" with { type: "text" };
import corsacRestoreVerify from "../../../../products/corsac/deploy/restore-verify.sh" with { type: "text" };
import corsacRestore from "../../../../products/corsac/deploy/restore.sh" with { type: "text" };
import corsacBoxOverlay from "../../../../products/corsac/deploy/shared-db.compose.yml" with { type: "text" };

// --- communications (Culpeo) ----------------------------------------------
import communicationsCompose from "../../../../products/communications/docker-compose.deploy.yml" with { type: "text" };
import communicationsEnvExample from "../../../../products/communications/.env.example" with { type: "text" };
import communicationsBackup from "../../../../products/communications/deploy/backup.sh" with { type: "text" };
import communicationsRestoreVerify from "../../../../products/communications/deploy/restore-verify.sh" with { type: "text" };
import communicationsRestore from "../../../../products/communications/deploy/restore.sh" with { type: "text" };
import communicationsBoxOverlay from "../../../../products/communications/deploy/shared-db.compose.yml" with { type: "text" };

// --- the suite's Postgres major upgrade (M0a.6) ----------------------------
// One script, in scripts/; each product's deploy/ holds a symlink to it, which deploys copy with `rsync -aL`. Pampas
// and Corsac stage it beside their backups; Cape is operate-only (D40), so `foxden update --database` stages it there.
import pgMajorUpgrade from "../../../../scripts/pg-major-upgrade.sh" with { type: "text" };

// --- the fleet's one backup/restore body ------------------------------------
// Same pattern: one file in scripts/, each den product's deploy/ holds a symlink to it (rsync -aL materializes it),
// and the product's backup.sh / restore.sh are thin shims that source it. The five template products stage it beside
// their backups; Arctic, Cape, Library and Pulse keep their own scripts and embed nothing here.
import backupRestore from "../../../../scripts/backup-restore.sh" with { type: "text" };
// The restore drill every product's restore-verify.sh sources, the same way.
import restoreDrill from "../../../../scripts/restore-drill.sh" with { type: "text" };

// --- management (admin/auth) ----------------------------------------------
import managementCompose from "../../../../products/admin/apps/auth/docker-compose.deploy.yml" with { type: "text" };
import managementEnvExample from "../../../../products/admin/apps/auth/.env.example" with { type: "text" };
import managementBackup from "../../../../products/admin/apps/auth/deploy/backup.sh" with { type: "text" };
import managementRestoreVerify from "../../../../products/admin/apps/auth/deploy/restore-verify.sh" with { type: "text" };
import managementRestore from "../../../../products/admin/apps/auth/deploy/restore.sh" with { type: "text" };
import managementBoxOverlay from "../../../../products/admin/apps/auth/deploy/shared-db.compose.yml" with { type: "text" };

// --- cape (Calls) -----------------------------------------------------------
import capeCompose from "../../../../products/cape/docker-compose.deploy.yml" with { type: "text" };
import capeEnvExample from "../../../../products/cape/.env.prod.example" with { type: "text" };
import capeBackup from "../../../../products/cape/deploy/backup.sh" with { type: "text" };
import capeRestoreVerify from "../../../../products/cape/deploy/restore-verify.sh" with { type: "text" };
import capeRestore from "../../../../products/cape/deploy/restore.sh" with { type: "text" };
import capeBoxOverlay from "../../../../products/cape/deploy/shared-db.compose.yml" with { type: "text" };

// --- library (Vulpes) --------------------------------------------------------
import libraryCompose from "../../../../products/library/docker-compose.deploy.yml" with { type: "text" };
import libraryEnvExample from "../../../../products/library/.env.prod.example" with { type: "text" };
import librarySeccomp from "../../../../products/library/renderer/seccomp.json" with { type: "text" };
import libraryBackup from "../../../../products/library/deploy/backup.sh" with { type: "text" };
import libraryRestoreVerify from "../../../../products/library/deploy/restore-verify.sh" with { type: "text" };
import libraryRestore from "../../../../products/library/deploy/restore.sh" with { type: "text" };
import libraryBoxOverlay from "../../../../products/library/deploy/shared-db.compose.yml" with { type: "text" };

import growthCompose from "../../../../products/growth/docker-compose.deploy.yml" with { type: "text" };
import growthEnvExample from "../../../../products/growth/.env.example" with { type: "text" };
import growthBackup from "../../../../products/growth/deploy/backup.sh" with { type: "text" };
import growthRestoreVerify from "../../../../products/growth/deploy/restore-verify.sh" with { type: "text" };
import growthRestore from "../../../../products/growth/deploy/restore.sh" with { type: "text" };
import growthBoxOverlay from "../../../../products/growth/deploy/shared-db.compose.yml" with { type: "text" };
import growthBoxFacts from "../../../../products/growth/deploy/box-facts.env" with { type: "text" };
import sechuraCompose from "../../../../products/sechura/docker-compose.deploy.yml" with { type: "text" };
import sechuraEnvExample from "../../../../products/sechura/.env.prod.example" with { type: "text" };
import sechuraBackup from "../../../../products/sechura/deploy/backup.sh" with { type: "text" };
import sechuraRestoreVerify from "../../../../products/sechura/deploy/restore-verify.sh" with { type: "text" };
import sechuraRestore from "../../../../products/sechura/deploy/restore.sh" with { type: "text" };

/** The scripts every product's `deploy/` carries. */
const deploy = (backup: string, restoreVerify: string, restore: string) => ({
  "deploy/backup.sh": backup,
  "deploy/restore-verify.sh": restoreVerify,
  "deploy/restore-drill.sh": restoreDrill as string,
  "deploy/restore.sh": restore,
});

/** Product id -> path relative to `productPath` -> contents. The keys are the `src` strings the plan's staging steps
 * ask for, so a missing entry throws at plan time rather than half-staging a box. */
const FILES: Record<string, Record<string, string>> = {
  recall: {
    "docker-compose.yml": recallCompose as string,
    "docker-compose.single-bot.yml": recallSingleBot as string,
    "docker-compose.two-bot.yml": recallTwoBot as string,
    "docker-compose.fleet-8.yml": recallFleet8 as string,
    ".env.prod.example": recallEnvExample as string,
    "infra/caddy/Caddyfile": recallCaddyfile as string,
    "scripts/disk-guard.sh": recallDiskGuard as string,
    ...deploy(recallBackup, recallRestoreVerify, recallRestore),
    "deploy/shared-db.compose.yml": recallBoxOverlay as string,
  },
  fennec: {
    "docker-compose.deploy.yml": fennecComposeDeploy as string,
    ".env.example": fennecEnvExample as string,
    ...deploy(fennecBackup, fennecRestoreVerify, fennecRestore),
    "deploy/shared-db.compose.yml": fennecBoxOverlay as string,
    "deploy/backup-restore.sh": backupRestore as string,
  },
  pampas: {
    "docker-compose.deploy.yml": pampasCompose as string,
    ".env.example": pampasEnvExample as string,
    ...deploy(pampasBackup, pampasRestoreVerify, pampasRestore),
    "deploy/shared-db.compose.yml": pampasBoxOverlay as string,
    "deploy/pg-major-upgrade.sh": pgMajorUpgrade as string,
    "deploy/backup-restore.sh": backupRestore as string,
  },
  corsac: {
    "compose.prod.yaml": corsacCompose as string,
    ".env.production.example": corsacEnvExample as string,
    ...deploy(corsacBackup, corsacRestoreVerify, corsacRestore),
    "deploy/shared-db.compose.yml": corsacBoxOverlay as string,
    "deploy/pg-major-upgrade.sh": pgMajorUpgrade as string,
    "deploy/backup-restore.sh": backupRestore as string,
  },
  communications: {
    "docker-compose.deploy.yml": communicationsCompose as string,
    ".env.example": communicationsEnvExample as string,
    ...deploy(communicationsBackup, communicationsRestoreVerify, communicationsRestore),
    "deploy/shared-db.compose.yml": communicationsBoxOverlay as string,
    "deploy/backup-restore.sh": backupRestore as string,
  },
  cape: {
    "docker-compose.deploy.yml": capeCompose as string,
    ".env.prod.example": capeEnvExample as string,
    ...deploy(capeBackup, capeRestoreVerify, capeRestore),
    "deploy/shared-db.compose.yml": capeBoxOverlay as string,
  },
  library: {
    "docker-compose.deploy.yml": libraryCompose as string,
    ".env.prod.example": libraryEnvExample as string,
    // The renderer's seccomp profile: the compose file's security_opt names ./renderer/seccomp.json (manifest stack.files).
    // TypeScript types a .json import as its JSON; `type: "text"` makes it the file's text, as the drift test proves.
    "renderer/seccomp.json": librarySeccomp as unknown as string,
    ...deploy(libraryBackup, libraryRestoreVerify, libraryRestore),
    "deploy/shared-db.compose.yml": libraryBoxOverlay as string,
  },
  growth: { "docker-compose.deploy.yml": growthCompose as string, ".env.example": growthEnvExample as string, ...deploy(growthBackup, growthRestoreVerify, growthRestore), "deploy/backup-restore.sh": backupRestore as string, "deploy/shared-db.compose.yml": growthBoxOverlay as string, "deploy/box-facts.env": growthBoxFacts as string },
  sechura: { "docker-compose.deploy.yml": sechuraCompose as string, ".env.prod.example": sechuraEnvExample as string, "renderer/seccomp.json": librarySeccomp as unknown as string, ...deploy(sechuraBackup, sechuraRestoreVerify, sechuraRestore) },
  management: {
    "docker-compose.deploy.yml": managementCompose as string,
    ".env.example": managementEnvExample as string,
    ...deploy(managementBackup, managementRestoreVerify, managementRestore),
    "deploy/shared-db.compose.yml": managementBoxOverlay as string,
    "deploy/backup-restore.sh": backupRestore as string,
  },
};

/** Every path this binary carries for one product: the drift test and `foxden install --json`'s provenance line. */
export function stackFilePaths(productId: string): string[] {
  return Object.keys(FILES[productId] ?? {});
}

/** One embedded file's contents. Throws rather than returning undefined: a manifest naming a file this binary lacks is
 * a build-time mistake, and the honest moment to say so is before the box is touched. */
export function stackFile(productId: string, relativePath: string): string {
  const forProduct = FILES[productId];
  if (!forProduct) {
    throw new Error(`foxden: no embedded stack files for app "${productId}".`);
  }
  const content = forProduct[relativePath];
  if (content === undefined) {
    const known = Object.keys(forProduct).join(", ");
    throw new Error(
      `foxden: this binary carries no "${relativePath}" for ${productId}. It carries: ${known}.`,
    );
  }
  return content;
}

/** The suite's Postgres major upgrade script, whichever product it is staged for (Cape has no embedded stack). */
export function pgMajorUpgradeScript(): string {
  return pgMajorUpgrade as string;
}

/** Does this binary carry the file? For steps that stage one only when the product has it (Arctic's disk guard). */
export function hasStackFile(productId: string, relativePath: string): boolean {
  return FILES[productId]?.[relativePath] !== undefined;
}
