/**
 * Which machine does a path answer mean?
 *
 * `--host` runs the wizard here and the install there, and a step marked
 * `boxPath` (steps.ts) names a file on THERE. A real Arctic install was
 * answered with the operator's Mac path for the backup passphrase: init wrote
 * `BACKUP_PASSPHRASE_FILE=/Users/…/backup-passphrase` into the box's `.env`
 * and then created a fresh passphrase file on the box under `/Users/…`: a
 * path that means nothing there, holding a passphrase that was not the one the
 * operator had escrowed.
 *
 * So over `--host` every `boxPath` answer is settled BEFORE the plan is built,
 * by asking both filesystems: reads only, nothing is written until the apply
 * phase:
 *   - it exists on the box               → it is a box path; used as it is.
 *   - it exists HERE                     → the operator handed us a local file:
 *                                          its contents are copied to the
 *                                          step's default box path, and `.env`
 *                                          gets that box path.
 *   - it exists on neither, and it is the step's own default
 *                                        → nothing to resolve; init generates
 *                                          it on the box, as it always has.
 *   - it exists on neither, and it is not the default
 *                                        → refused, naming BOTH sides checked.
 *
 * A local install (no `--host`) is one machine and keeps today's behaviour
 * untouched: this returns the answers it was given.
 */

import type { FsPort } from "../../ports/fs.ts";
import type { Answers, InitStep } from "./steps.ts";

/** A file to place on the box, keyed by its box path (`PlanOptions.importedFiles`). */
interface ImportedFile {
  content: string;
  /** Where it was read from on THIS machine: for the review line. */
  from: string;
}

export type BoxPathOutcome =
  | { ok: true; answers: Answers; imported: Record<string, ImportedFile>; notes: string[] }
  | { ok: false; message: string };

export interface BoxPathInput {
  steps: readonly InitStep[];
  answers: Answers;
  /** The install target's filesystem: the box over `--host`. */
  boxFs: FsPort;
  /** This machine's filesystem, where the operator's own files are. */
  localFs: FsPort;
  /** Is the box a different machine from this one? False = nothing to settle. */
  remote: boolean;
}

export async function resolveBoxPathAnswers(input: BoxPathInput): Promise<BoxPathOutcome> {
  const answers: Answers = { ...input.answers };
  const imported: Record<string, ImportedFile> = {};
  const notes: string[] = [];
  if (!input.remote) return { ok: true, answers, imported, notes };

  for (const step of input.steps) {
    if (step.boxPath !== true) continue;
    const given = (answers[step.id] ?? "").trim();
    if (given === "") continue;
    if (await input.boxFs.exists(given)) continue;
    if (!(await input.localFs.exists(given))) {
      if (given === step.defaultValue) continue; // init creates it on the box
      return { ok: false, message: notFoundMessage(step, given) };
    }
    const target = step.defaultValue;
    if (target === undefined) {
      // No box path to copy to: a `boxPath` step without a default cannot be
      // rescued, so say what was asked rather than writing a laptop path.
      return { ok: false, message: notFoundMessage(step, given) };
    }
    imported[target] = { content: await input.localFs.readFile(given), from: given };
    answers[step.id] = target;
    notes.push(
      `foxden install: ${given} is a file on this machine, not on the server; its contents will be copied to ${target}, ` +
        `and .env will name ${target}.`,
    );
  }
  return { ok: true, answers, imported, notes };
}

function notFoundMessage(step: InitStep, given: string): string {
  const target = step.defaultValue;
  return (
    `foxden install: ${step.flag} names ${given}, which exists on neither machine, not on the server you are installing ` +
    `onto, and not on this one.\n` +
    `  ${step.title}\n` +
    `  → give a path that already exists on the server, or a file on THIS machine to copy over` +
    (target === undefined ? "" : `, or leave it blank for the default ${target} (foxden generates it on the server)`)
  );
}
