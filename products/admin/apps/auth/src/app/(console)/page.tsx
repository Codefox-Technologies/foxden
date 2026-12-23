import Link from "next/link";
import { AvatarStack } from "@brand/react/Avatar";
import { Card, Chip, Field, Input, buttonClass } from "@brand/react/controls";
import { CardHeader, CardBody } from "@brand/react/Card";
import { Sparkline } from "@brand/react/Charts";
import { Tiles, Figure } from "@brand/react/Figures";
import { SectionHead, SettingsRow } from "@brand/react/Frame";
import { Icon, type IconName } from "@brand/react/icons";
import { Accordion } from "@brand/react/Navigation";
import { Alert, Progress } from "@brand/react/Notice";
import { FormGrid } from "@brand/react/FormLayout";
import { ActionForm } from "@/components/action-form";
import { nameWorkspaceAction } from "./actions";
import { WhereFields } from "@/components/where-fields";
import { AdminPageHeader } from "@/components/workspace";
import { DemoKeepsOff } from "@/components/server-actions-off";
import { db } from "@/db/client";
import { installedIntegrations } from "@/lib/integrations";
import { OVERVIEW_DAYS, aiCallsLine, attentionItems, besideSteps, companyNamed, loadOverviewNumbers, nextStep, startSteps, stillStarting, type AttentionItem } from "@/lib/overview";
import { companyMonth, monthValue, monthWords, tallyWords } from "@/lib/month";
import { readServerResources } from "@/lib/server-resources";
import { requireAdmin } from "@/lib/session";
import { whereChoices } from "@/lib/where-choices";
import { getOrgBrand } from "@/modules/brand/service";
import { loadWorkspace } from "@/lib/workspace";
import { APP_AI_TIERS } from "@/modules/llm/readiness";
import { IDENTITY_NAME_MAX } from "@/modules/identities/service";
import { getOrg } from "@/modules/orgs/service";
import { isDemoVisitor } from "@/modules/signin/demo-door";
import { readSetup, setupProblemCount } from "@/modules/setup/service";
import { emailSignInConfig } from "@/config/env";
import { ServerOpButton } from "@/components/server-op";
import { controlState } from "@/modules/server-control/client";
import { readBackups } from "@/lib/start";
import { formatMicroUsd } from "./usage/format";

export const metadata = { title: "Home" };
export const dynamic = "force-dynamic";

const ATTENTION_ICON: Record<AttentionItem["tone"], IconName> = { danger: "alert", warning: "warning", info: "info" };
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [admin, workspace, params] = await Promise.all([requireAdmin(), loadWorkspace(), searchParams]);
  const [numbers, server, setup, org, backups, control] = await Promise.all([loadOverviewNumbers(db), readServerResources(), readSetup(), getOrg(db, admin.orgId), readBackups(), controlState()]);
  const { products, providers, signIn } = workspace;
  const canWrite = admin.role === "owner";
  const month = companyMonth(products, { money: canWrite });
  const words = monthWords(month.month);
  // Only where the server offers it.
  const canRestart = canWrite && control.state === "on" && control.info.ops.includes("restart");
  // The demo's visitor never sees the box it runs on (memory, disk and uptime are a real server's).
  const demo = isDemoVisitor(admin);
  const needsAi = products.some(product => APP_AI_TIERS[product.id].length > 0);
  const integrations = installedIntegrations(products.map(product => product.id), products.flatMap(product => product.mirror ? [product.mirror] : []));
  const attention = attentionItems({ products, integrations, setupProblems: setupProblemCount(setup), signIn, providers, needsAi, server, invitations: numbers.invitations, canWrite, backups });
  const company = org ? { name: org.name, domain: org.domain } : null;
  const steps = startSteps({ mail: emailSignInConfig() !== null, backupsLeave: backups && backups.destination !== null, company, signIn, products, people: numbers.people, invitations: numbers.invitations, providers, needsAi, assistantConnected: numbers.assistantConnected });
  const starting = stillStarting({ signIn, people: numbers.people, invitations: numbers.invitations });
  const stepsDone = steps.filter(step => step.done).length;
  const next = nextStep(steps);
  // A workspace is called after its email domain until somebody types its name.
  const askName = starting && canWrite && !companyNamed(company);
  const brand = askName ? await getOrgBrand(db, admin.orgId) : null;
  const needs = starting ? besideSteps(attention, steps, org?.createdAt ?? null) : attention;
  const urgent = needs.filter(item => item.tone === "danger" || item.id === "disk" || item.id === "memory");
  const later = needs.filter(item => !urgent.includes(item));
  const folded = stepsDone * 2 > steps.length;
  const stepRow = (step: (typeof steps)[number]) => <li key={step.id}><SettingsRow href={step.href} icon={step.done ? <Icon name="check-circle" /> : <Chip tone="neutral">{steps.indexOf(step) + 1}</Chip>} label={step.label} hint={step.detail}>{step.done ? <Chip tone="success">Done</Chip> : step.id === next?.id ? <Chip tone="accent">Next</Chip> : null}</SettingsRow></li>;
  const faces = workspace.people.filter(person => person.status === "active" && person.kind === "person").map(person => ({ name: person.name ?? person.email, person: person.id }));
  const figures = <Tiles label="Workspace at a glance" layout="hero" pairs>
        <Figure lead name="People" value={numbers.people} unit={numbers.people === 1 ? "person" : "people"} href="/people" detail={[`${numbers.signedInThisWeek} signed in this week`, numbers.invitations ? `${numbers.invitations} invited` : null, numbers.agents ? count(numbers.agents, "agent") : null].filter(Boolean).join(" · ")}>
          <AvatarStack people={faces} max={8} size="md" />
        </Figure>
        {/* A request that was turned away is said beside the calls, never counted as one (`aiCallsLine`). */}
        <Figure name={`AI, last ${OVERVIEW_DAYS} days`} value={formatMicroUsd(numbers.ai.costMicroUsd)} href="/usage" detail={aiCallsLine(numbers.ai)}>
          <Sparkline label="AI requests a day, last 14 days" values={numbers.ai.daily} width={150} height={28} />
        </Figure>
        {/* A rolling day. The gateway's own tools are counted too. */}
        <Figure name="Assistants, last 24 hours" value={numbers.assistantCalls.toLocaleString()} unit={numbers.assistantCalls === 1 ? "call" : "calls"} href="/assistants" detail={numbers.assistantCalls > 0 ? "Tool calls by assistants, in every product" : numbers.assistantConnected ? "No tool calls in the last 24 hours" : "Nobody has connected an assistant yet"} />
      </Tiles>;

  return <div className="admin-page">
    <AdminPageHeader title={admin.orgName} description="What needs you, and how the month is going." actions={<>
      <Link href="/connections" className={buttonClass({ variant: "secondary" })}><Icon name="plug" />Connect your assistant</Link>
      {canWrite && <Link href="/people?invite" className={buttonClass({ variant: "primary" })}><Icon name="user-plus" />Invite someone</Link>}
    </>} />

    {!demo && urgent.length > 0 && <section className="grid gap-3" aria-label="Needs you now">
      {urgent.map(item => <Alert key={item.id} tone={item.tone === "danger" ? "danger" : "warning"} title={item.title} action={<span className="flex flex-wrap gap-2">{canRestart && item.restart && <ServerOpButton op="restart" fields={{ product: item.restart.app }} label={`Restart ${item.restart.name}`} done={`${item.restart.name} is back.`} confirm={`Restart ${item.restart.name}?\n\nPeople using it are cut off for a minute or two.`} />}<Link href={item.href} className={buttonClass({ variant: item.tone === "danger" && !(canRestart && item.restart) ? "primary" : "secondary", size: "sm" })}>{item.action}<Icon name="arrow-right" /></Link></span>}>{item.detail}</Alert>)}
    </section>}

    {params.denied === "owner_required" && <Alert tone="warning" title="Only a workspace owner can make this change.">You can view these settings. Ask an owner to update them.</Alert>}

    {demo && <DemoKeepsOff />}

    {starting && !demo && <Card id="start">
      <CardHeader title={askName ? "Welcome to Foxden" : "Get your workspace ready"} subtitle={askName ? "A few steps and your team can sign in to every product. Start with your company's name." : "Each step opens the page that finishes it. Come back here for the next one."} ruled />
      <CardBody><Progress label={`${stepsDone} of ${steps.length} steps done`} value={stepsDone} max={steps.length} aria-valuetext={`${stepsDone} of ${steps.length} steps done`} /></CardBody>
      {askName && <CardBody>
        <ActionForm action={nameWorkspaceAction} submitLabel="Save and continue" tone="primary" className="admin-settings-form">
          <FormGrid>
            <Field label="Company name" hint="Shown in every product, on emails and on documents."><Input name="company" required maxLength={200} autoComplete="organization" placeholder="Northstar Studio" /></Field>
            {!admin.name && <Field label="Your name" hint="How your team sees you."><Input name="ownName" maxLength={IDENTITY_NAME_MAX} autoComplete="name" placeholder="Alex Morgan" /></Field>}
            <WhereFields country={brand?.country ?? null} timeZone={brand?.timeZone ?? null} choices={whereChoices()} suggest />
          </FormGrid>
        </ActionForm>
      </CardBody>}
      {folded
        ? <>
          <ol aria-label="Steps left to get your workspace ready">{steps.filter(step => !step.done).map(stepRow)}</ol>
          <Accordion flush items={[{ value: "done", title: `${count(stepsDone, "step")} done`, content: <ol aria-label="Steps done">{steps.filter(step => step.done).map(stepRow)}</ol> }]} />
        </>
        : <ol aria-label="Steps to get your workspace ready">{steps.map(stepRow)}</ol>}
    </Card>}

    {demo ? null : later.length
      ? <Card id="attention">
        <CardHeader title={urgent.length ? "Also needs your attention" : "Needs your attention"} ruled />
        <ul aria-label="Things that need your attention">
          {later.map(item => <li key={item.id}><SettingsRow href={item.href} icon={<Icon name={ATTENTION_ICON[item.tone]} />} label={item.title} hint={item.detail}><span className="max-sm:hidden">{item.action}</span></SettingsRow></li>)}
        </ul>
      </Card>
      : !starting && !urgent.length && <Alert tone="success" title="Nothing needs you">Every product answers, sign-in is set up and the server has room.</Alert>}

    {figures}

    {/* The demo never leaves "starting": it has no way to sign in but its door. */}
    {(!starting || demo) && month.soFar.length > 0 && <section id="month" className="grid gap-3" aria-label={`${words.name} so far`}>
      <SectionHead title={`${words.name} so far`} aside="Months are counted in UTC" />
      <Tiles label={`${words.name} so far`} layout="hero" pairs>
        {month.soFar.map((figure, index) => figure.now && figure.last
          ? <Figure key={figure.id} lead={index === 0} name={figure.label} {...monthValue(figure.id, figure.now)}
            detail={`${tallyWords(figure.id, figure.last.sameDay)} ${words.sameDay}`} foot={`${tallyWords(figure.id, figure.last.whole)} in ${words.whole}`} />
          : <Figure key={figure.id} lead={index === 0} name={figure.label} value="Unknown" detail={`${figure.product} did not say`} />)}
      </Tiles>
    </section>}
    {(!starting || demo) && month.open.length > 0 && <Card id="open">
      <CardHeader title="Open now" ruled />
      <ul aria-label="Open now">
        {month.open.map(figure => <li key={figure.id}><SettingsRow label={figure.label} hint={figure.now ? figure.product : `${figure.product} did not say`}><span className="text-end max-sm:max-w-44">{figure.now ? tallyWords(figure.id, figure.now) : "Unknown"}</span></SettingsRow></li>)}
      </ul>
    </Card>}
  </div>;
}
