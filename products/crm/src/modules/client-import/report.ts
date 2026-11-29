import path from "node:path";
import type { ApplyResult } from "./apply";
import { isImageFile } from "./rules";
import type { Plan, PlanFile, PlanGroup } from "./types";
import { formatDateTime } from "@codefox/shared/format";

/**
 * The plan and the apply as a person reads them: one section
 * per client, then everything nobody could place. The report names files and
 * says why; it never quotes what a file holds, so it can be shared, and a
 * credential file or a client's code appears only by its name.
 */

const cell = (s: string | number | null | undefined) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const when = (iso: string) => formatDateTime(iso, { timeZone: "UTC", zone: true });
const where = (g: PlanGroup) => [path.basename(g.root), g.folder].filter(Boolean).join("/") + "/";
const counts = (files: PlanFile[]) => ({
  import: files.filter((f) => f.action === "import").length,
  skip: files.filter((f) => f.action === "skip").reduce((n, f) => n + (f.fileCount ?? 1), 0),
  refuse: files.filter((f) => f.action === "refuse").reduce((n, f) => n + (f.fileCount ?? 1), 0),
});
const shown = (f: PlanFile) => (f.fileCount !== undefined ? `${f.path} (${plural(f.fileCount, "file")})` : f.path);

function list(paths: string[], max = 8): string {
  const head = paths.slice(0, max).map((p) => `\`${p}\``).join(", ");
  return paths.length > max ? `${head} and ${paths.length - max} more` : head;
}

function filesSection(files: PlanFile[]): string[] {
  const out: string[] = [];
  const imports = files.filter((f) => f.action === "import");
  if (imports.length) {
    out.push(`#### To import (${imports.length})`, "", "| File | Kind | Audience | Confidential | Title | Why |", "|---|---|---|---|---|---|");
    for (const f of imports) {
      const kind = f.kind !== f.guessedKind ? `${f.kind} (changed from ${f.guessedKind})` : `${f.kind}${f.kind === "other" ? " (nothing fitted)" : ""}`;
      const extras = [f.textFrom ? `text from \`${f.textFrom}\`` : "", f.status ? `status ${f.status}` : "", f.matchedBy ? `matched by ${f.matchedBy}` : ""].filter(Boolean).join("; ");
      if (f.versionOf) {
        out.push(`| \`${cell(f.path)}\` | version ${f.versionRank} of \`${cell(f.versionOf)}\` | | | | ${cell(f.reason)} |`);
        continue;
      }
      out.push(`| \`${cell(f.path)}\` | ${cell(kind)} | ${f.audience} | ${f.confidential ? `yes: ${cell(f.confidentialReason ?? "marked by hand")}` : "no"} | ${cell(f.title)} | ${cell([f.reason === "client material" ? "" : f.reason, extras].filter(Boolean).join("; "))} |`);
    }
    out.push("");
  }
  const refused = files.filter((f) => f.action === "refuse");
  if (refused.length) {
    out.push(`#### Refused (${refused.length})`, "", "| File or folder | Rule | Why |", "|---|---|---|");
    for (const f of refused) {
      const creds = f.credentialFiles?.length ? ` Holds credential files by name (never opened): ${f.credentialFiles.map((c) => `\`${c}\``).join(", ")}.` : "";
      out.push(`| \`${cell(shown(f))}\` | ${f.rule} | ${cell(f.reason + creds)} |`);
    }
    out.push("");
  }
  const skipped = files.filter((f) => f.action === "skip");
  if (skipped.length) {
    out.push(`#### Skipped (${skipped.length})`, "");
    const byRule = new Map<string, PlanFile[]>();
    for (const f of skipped) byRule.set(f.rule, [...(byRule.get(f.rule) ?? []), f]);
    for (const [rule, group] of [...byRule].sort((a, b) => b[1].length - a[1].length)) {
      const reasons = [...new Set(group.map((f) => f.reason))];
      const why = reasons.length === 1 ? reasons[0] : `${reasons[0]}${reasons.length > 1 ? ` (and ${reasons.length - 1} similar)` : ""}`;
      out.push(`- **${rule}** (${group.length}): ${list(group.map(shown))}. ${why}.`);
    }
    out.push("");
  }
  return out;
}

function groupSection(g: PlanGroup, heading: string): string[] {
  const out = [heading, ""];
  out.push(`Folder \`${where(g)}\`: ${g.match}.`);
  if (g.companyId) {
    out.push(
      g.dealId
        ? `Deal: ${g.dealTitle} (\`${g.dealId}\`), ${g.dealMatch}.`
        : `Deal: none. ${g.dealMatch}.${g.dealCandidates?.length ? ` Open deals: ${g.dealCandidates.map((d) => `${d.title} (\`${d.id}\`)`).join(", ")}.` : ""}`,
    );
  } else if (g.candidates.length) {
    out.push(`Candidates: ${g.candidates.map((c) => `${c.name} (\`${c.id}\`, ${c.how})`).join("; ")}.`);
  }
  out.push("", ...filesSection(g.files));
  if (g.decisions.length) {
    out.push(`#### Decisions (${g.decisions.length})`, "", "| From | Topics | Decision | Decided by | When | Recorded | Note |", "|---|---|---|---|---|---|---|");
    for (const d of g.decisions) {
      const mapped = d.topicMapping.filter((m) => m.how !== "its key").map((m) => `${m.from} → ${m.to} (${m.how})`).join("; ");
      out.push(`| \`${cell(d.from)}\` #${d.index + 1} | ${cell(d.topics.join(", "))}${mapped ? ` (${cell(mapped)})` : ""} | ${cell(d.decision)} | ${cell(d.decidedBy ?? "nobody named")} | ${cell(d.decidedAt?.slice(0, 10) ?? "")} | ${d.record ? `yes, on the ${d.scope}` : "no"} | ${cell(d.note ?? "")} |`);
    }
    out.push("");
  }
  if (g.proposals.length) {
    out.push(`#### Proposals (${g.proposals.length})`, "");
    for (const p of g.proposals) {
      out.push(`- Mark the deal's NDA signed on ${p.happenedAt}, from \`${p.file}\` (${p.evidence}). Deal: ${p.dealId ? `\`${p.dealId}\`` : "none chosen"}. ${p.accept ? "**Accepted.**" : "Not accepted:"} ${p.note ?? ""}`.trim());
    }
    out.push("");
  }
  return out;
}

export function renderPlanReport(plan: Plan): string {
  const matched = plan.groups.filter((g) => g.companyId);
  const unmatched = plan.groups.filter((g) => !g.companyId);
  const byCompany = new Map<string, PlanGroup[]>();
  for (const g of matched) byCompany.set(g.companyId!, [...(byCompany.get(g.companyId!) ?? []), g]);

  const out: string[] = [
    "# Import plan",
    "",
    `Made ${when(plan.createdAt)} against ${plan.against}. A dry run: nothing was written to Fennec. Read it, correct the plan (\`import-plan.json\`) where a guess is wrong, then run \`apply\` on it.`,
    "",
    `Folders: ${plan.roots.map((r) => `\`${r}\``).join(", ")}.`,
    "",
    "## Summary",
    "",
    "| Client | Deal | Import | Skip | Refuse | Decisions | Proposals |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const groups of byCompany.values()) {
    const files = groups.flatMap((g) => g.files);
    const c = counts(files);
    const deal = groups.find((g) => g.dealId);
    out.push(
      `| ${cell(groups[0]!.companyName)} | ${deal ? cell(deal.dealTitle) : groups.some((g) => g.dealCandidates?.length) ? "several: choose" : "none"} | ${c.import} | ${c.skip} | ${c.refuse} | ${groups.reduce((n, g) => n + g.decisions.length, 0)} | ${groups.reduce((n, g) => n + g.proposals.length, 0)} |`,
    );
  }
  if (unmatched.length) {
    const c = counts(unmatched.flatMap((g) => g.files));
    out.push(`| Unmatched (${plural(unmatched.length, "folder")}) | | ${c.import} | ${c.skip} | ${c.refuse} | ${unmatched.reduce((n, g) => n + g.decisions.length, 0)} | |`);
  }
  out.push("", "Skip and refuse count files, including those inside folders taken whole.", "");

  const all = plan.groups.flatMap((g) => g.files.map((f) => ({ g, f })));
  const todo: string[] = [];
  const waiting = unmatched.flatMap((g) => g.files).filter((f) => f.action === "import").length;
  if (waiting) todo.push(`${plural(waiting, "file")} would import but ${waiting === 1 ? "has" : "have"} no company: set \`companyId\` on ${waiting === 1 ? "its" : "their"} group (the candidates are listed under Unmatched), or leave ${waiting === 1 ? "it" : "them"} out.`);
  const severalDeals = matched.filter((g) => g.dealCandidates?.length);
  if (severalDeals.length) todo.push(`${[...new Set(severalDeals.map((g) => g.companyName))].join(", ")}: several open deals, so the files go on the company until \`dealId\` names one.`);
  const confidential = all.filter(({ f }) => f.action === "import" && f.confidential);
  if (confidential.length) todo.push(`${plural(confidential.length, "document")} marked confidential from security findings in the text: check each (${list(confidential.map(({ g, f }) => `${where(g)}${f.path}`), 5)}).`);
  const credentialText = all.filter(({ f }) => f.rule === "credential-content");
  if (credentialText.length) todo.push(`${plural(credentialText.length, "file")} refused for credential-shaped text: look at each and decide (${list(credentialText.map(({ g, f }) => `${where(g)}${f.path}`), 5)}). Set \`action\` to \`import\` to store one anyway, confidential and internal.`);
  const credentialFiles = all.filter(({ f }) => f.rule === "credential-name" || f.credentialFiles?.length);
  if (credentialFiles.length) todo.push(`Credential files sit among the client material (${list(credentialFiles.flatMap(({ g, f }) => (f.credentialFiles?.length ? f.credentialFiles.map((c) => `${where(g)}${f.path}${c}`) : [`${where(g)}${f.path}`])), 6)}): they are never imported; move or delete them where they lie.`);
  const versions = all.filter(({ f }) => f.action === "import" && f.versionOf);
  if (versions.length) {
    const chains = new Set(versions.map(({ g, f }) => `${where(g)}${f.versionOf}`));
    todo.push(`${plural(versions.length, "file")} grouped as later versions of ${plural(chains.size, "document")} (same name but for a suffix such as -v2, -final or a date): delete \`versionOf\` on any that is a document of its own.`);
  }
  // A screenshot filed as other is right; the documents are what a person should look at.
  const others = all.filter(({ f }) => f.action === "import" && f.kind === "other" && !f.versionOf && !isImageFile(f.path));
  if (others.length) todo.push(`${plural(others.length, "document")} filed as \`other\` because nothing in the name or text said what ${others.length === 1 ? "it is" : "they are"}: correct the \`kind\` of any that matter.`);
  const proposals = plan.groups.flatMap((g) => g.proposals.filter((p) => !p.note?.includes("already marked")));
  if (proposals.length) todo.push(`${plural(proposals.length, "signed NDA")} found: set \`accept\` to \`true\` on the proposal to mark the deal's NDA signed (never done otherwise).`);
  const noDecider = plan.groups.flatMap((g) => g.decisions.filter((d) => !d.decidedBy));
  if (noDecider.length) todo.push(`${plural(noDecider.length, "decision")} without a person who decided: set \`decidedBy\` and \`record\`.`);
  out.push("## Before you apply", "", ...(todo.length ? todo.map((t) => `- ${t}`) : ["- Nothing needs a decision: every file has a company and every guess stands on its reason."]), "");

  for (const groups of byCompany.values()) {
    const first = groups[0]!;
    out.push(`## ${first.companyName} (\`${first.companyId}\`)`, "");
    for (const g of groups) out.push(...groupSection(g, `### \`${where(g)}\``));
  }
  if (unmatched.length) {
    out.push("## Unmatched", "", "Folders and files no company could be chosen for. Nothing here is imported unless a person sets a `companyId`.", "");
    for (const g of unmatched) out.push(...groupSection(g, `### \`${where(g)}\``));
  }
  return out.join("\n");
}

export function renderApplyReport(result: ApplyResult, against: string, now = new Date()): string {
  const out = ["# Import applied", "", `${when(now.toISOString())}, to ${against}.`, ""];
  for (const c of result.companies) {
    out.push(`## ${c.companyName} (\`${c.companyId}\`)`, "");
    const line = (label: string, items: Array<{ path: string; title: string; documentId?: string; version?: number; why?: string; kind?: string; confidential?: boolean; audience?: string }>, show: (i: (typeof items)[number]) => string) => {
      if (items.length === 0) return;
      out.push(`- ${label} (${items.length}):`);
      for (const i of items) out.push(`  - ${show(i)}`);
    };
    line("Added", c.added, (i) => `${i.title} (\`${i.documentId}\`, ${i.kind}, ${i.audience}${i.confidential ? ", confidential" : ""}) from \`${i.path}\``);
    line("New versions", c.versions, (i) => `${i.title}: version ${i.version} (\`${i.documentId}\`) from \`${i.path}\``);
    line("Already on the record", c.already, (i) => `\`${i.path}\`: ${i.why}`);
    line("Refused", c.refused, (i) => `\`${i.path}\`: ${i.why}`);
    line("Failed", c.failed, (i) => `\`${i.path}\`: ${i.why}`);
    const d = c.decisions;
    if (d.recorded || d.already || d.skipped.length || d.failed.length) {
      out.push(`- Decisions: ${d.recorded} recorded, ${d.already} already on the record${d.skipped.length ? `, ${d.skipped.length} left out` : ""}${d.failed.length ? `, ${d.failed.length} failed` : ""}.`);
      for (const s of [...d.skipped, ...d.failed]) out.push(`  - ${s}`);
    }
    for (const m of c.milestones) out.push(`- Milestone: ${m}.`);
    out.push("");
  }
  if (result.companies.length === 0) out.push("Nothing was imported: no group in the plan has a company.", "");
  if (result.unmatchedFiles) out.push(`${plural(result.unmatchedFiles, "file")} marked to import had no company and ${result.unmatchedFiles === 1 ? "was" : "were"} left out.`, "");
  return out.join("\n");
}
