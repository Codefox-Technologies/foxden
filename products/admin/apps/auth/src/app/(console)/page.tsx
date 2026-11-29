import Link from "next/link";
import { Avatar, AvatarStack } from "@brand/react/Avatar";
import { Card, Chip, Field, Input, buttonClass } from "@brand/react/controls";
import { CardHeader, CardBody } from "@brand/react/Card";
import { Sparkline } from "@brand/react/Charts";
import { Tiles, Figure } from "@brand/react/Figures";
import { KeyFacts, SectionHead, SettingsRow } from "@brand/react/Frame";
import { Icon, type IconName } from "@brand/react/icons";
import { List, ListItem } from "@brand/react/List";
import { Accordion } from "@brand/react/Navigation";
import { LocalTime } from "@brand/react/LocalTime";
import { Alert, Meter, Progress } from "@brand/react/Notice";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import { EmptyState } from "@brand/react/feedback";
import { FormGrid } from "@brand/react/FormLayout";
import { ActionForm } from "@/components/action-form";
import { nameWorkspaceAction } from "./actions";
import { AppMark } from "@/components/app-mark";
import { RefreshStatus } from "@/components/refresh-status";
import { AdminPageHeader } from "@/components/workspace";
import { DemoKeepsOff } from "@/components/server-actions-off";
import { db } from "@/db/client";
import { installedIntegrations } from "@/lib/integrations";
import { BUSINESS_DAYS, OVERVIEW_DAYS, aiCallsLine, attentionItems, buildLabel, companyNamed, loadBusinessWeek, loadOverviewNumbers, nextStep, productUse, startSteps, stillStarting, type AttentionItem } from "@/lib/overview";
import { readServerResources, usedPercent } from "@/lib/server-resources";
import { productName } from "@/lib/workspace-products";
import { requireAdmin } from "@/lib/session";
import { loadWorkspace } from "@/lib/workspace";
import { recentLogins } from "@/modules/identities/service";
import { APP_AI_TIERS } from "@/modules/llm/readiness";
import { IDENTITY_NAME_MAX } from "@/modules/identities/service";
import { getOrg } from "@/modules/orgs/service";
import { isDemoVisitor } from "@/modules/signin/demo-door";
import { readSetup, setupProblemCount } from "@/modules/setup/service";
import { emailSignInConfig } from "@/config/env";
import { ServerOpButton } from "@/components/server-op";
import { controlConfig, controlState, rememberedControlRead } from "@/modules/server-control/client";
import { backupsView } from "@/modules/server-control/readers";
import { formatBytes, formatDuration } from "@codefox/shared/format";
import { formatMicroUsd } from "./usage/format";

export const metadata = { title: "Home" };
export const dynamic = "force-dynamic";

const ATTENTION_ICON: Record<AttentionItem["tone"], IconName> = { danger: "alert", warning: "warning", info: "info" };
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A cell's unit, for a phone: the table folds to one line a row there, and a bare number has no heading above it. */
const phone = (words: string) => <span className="sm:hidden">{`\u00a0${words}`}</span>;

/** "3 days", or hours and minutes under a day. */
const upFor = (seconds: number) => (seconds >= 86_400 ? count(Math.floor(seconds / 86_400), "day") : formatDuration(seconds, { minutes: true }));

/**
 * The one dashboard (product owner): the suite and the server it runs on, on one page. Who is in, what
 * is running and what it costs; what needs a person, beside the machine's own health; what the company did this
 * week in each product; then every product on one line, from who uses it to what its AI cost. Everything is
 * read by Admin itself on this page load; a product is asked only for its mirror.
 */
export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [admin, workspace, params] = await Promise.all([requireAdmin(), loadWorkspace(), searchParams]);
  const [numbers, server, setup, logins, org, business, backups, control] = await Promise.all([loadOverviewNumbers(db), readServerResources(), readSetup(), recentLogins(db, 6), getOrg(db, admin.orgId), loadBusinessWeek(db, workspace.products.map(product => product.id)), controlConfig() ? rememberedControlRead("backups", 60_000).then(backupsView) : null, controlState()]);
  const { products, providers, signIn } = workspace;
  const canWrite = admin.role === "owner";
  // The same Restart the Products page offers (`ServerOpButton`, op `restart`), only where the server offers it.
  const canRestart = canWrite && control.state === "on" && control.info.ops.includes("restart");
  // The playground's shared demo: its visitor sees the workspace, never the box it runs on (its memory, disk and
  // uptime are a real server's) nor a setup to-do list they could not finish (`modules/signin/demo-door.ts`).
  const demo = isDemoVisitor(admin);
  const needsAi = products.some(product => APP_AI_TIERS[product.id].length > 0);
  const integrations = installedIntegrations(products.map(product => product.id), products.flatMap(product => product.mirror ? [product.mirror] : []));
  const attention = attentionItems({ products, integrations, setupProblems: setupProblemCount(setup), signIn, providers, needsAi, server, invitations: numbers.invitations, canWrite, backups });
  const company = org ? { name: org.name, domain: org.domain } : null;
  const steps = startSteps({ mail: emailSignInConfig() !== null, company, signIn, products, people: numbers.people, invitations: numbers.invitations, providers, needsAi, assistantConnected: numbers.assistantConnected });
  // The checklist is for a workspace still being set up: it leaves once people can sign in and a second person is on
  // their way in. Until then it carries the optional steps, so the list below keeps only what is wrong.
  const starting = stillStarting({ signIn, people: numbers.people, invitations: numbers.invitations });
  const stepsDone = steps.filter(step => step.done).length;
  const next = nextStep(steps);
  // The one step done right here: a workspace is called after its email domain until somebody types its name.
  const askName = starting && canWrite && !companyNamed(company);
  const needs = starting ? attention.filter(item => item.tone !== "info") : attention;
  // What is broken, and a server running out of room, lead the page as alerts, above the checklist and the
  // figures: a full disk is not a step in a list. The rest stays in the attention card further down.
  const urgent = needs.filter(item => item.tone === "danger" || item.id === "disk" || item.id === "memory");
  const later = needs.filter(item => !urgent.includes(item));
  // Past half way, the checklist keeps what is left in view and folds what is done.
  const folded = stepsDone * 2 > steps.length;
  const stepRow = (step: (typeof steps)[number]) => <li key={step.id}><SettingsRow href={step.href} icon={step.done ? <Icon name="check-circle" /> : <Chip tone="neutral">{steps.indexOf(step) + 1}</Chip>} label={step.label} hint={step.detail}>{step.done ? <Chip tone="success">Done</Chip> : step.id === next?.id ? <Chip tone="accent">Next</Chip> : null}</SettingsRow></li>;
  const faces = workspace.people.filter(person => person.status === "active" && person.kind === "person").map(person => ({ name: person.name ?? person.email, person: person.id }));
  // The machine, as this process sees it. Load is jobs waiting for a processor, so against the processor count it
  // reads as how busy the machine is.
  const busy = server.load === null || server.cpus === null ? null : Math.min(100, Math.round((server.load / server.cpus) * 100));
  const serverUp = server.uptimeSeconds === null ? null : upFor(server.uptimeSeconds);
  // What needs a person comes first, then the figures.
  const figures = <Tiles label="Workspace at a glance" layout="hero" pairs>
        <Figure lead name="People" value={numbers.people} unit={numbers.people === 1 ? "person" : "people"} href="/people" detail={[`${numbers.signedInThisWeek} signed in this week`, numbers.invitations ? `${numbers.invitations} invited` : null, numbers.agents ? count(numbers.agents, "agent") : null].filter(Boolean).join(" · ")}>
          <AvatarStack people={faces} max={8} size="md" />
        </Figure>
        {/* The calls a provider answered. A request that was turned away (a wrong key) is said beside them, never
            counted as a call (`aiCallsLine`). The line under it draws every request, answered or not. */}
        <Figure name={`AI, last ${OVERVIEW_DAYS} days`} value={formatMicroUsd(numbers.ai.costMicroUsd)} href="/usage" detail={aiCallsLine(numbers.ai)}>
          <Sparkline label="AI requests a day, last 14 days" values={numbers.ai.daily} width={150} height={28} />
        </Figure>
        {/* A rolling day, so it says so. Every call through the gateway is in it, the gateway's own tools too. */}
        <Figure name="Assistants, last 24 hours" value={numbers.assistantCalls.toLocaleString()} unit={numbers.assistantCalls === 1 ? "call" : "calls"} href="/assistants" detail={numbers.assistantCalls > 0 ? "Tool calls by assistants, in every product" : numbers.assistantConnected ? "No tool calls in the last 24 hours" : "Nobody has connected an assistant yet"} />
      </Tiles>;

  const serverCard = <Card id="server">
    <CardHeader title="Server" actions={<RefreshStatus compact />} ruled />
    <CardBody>
      <div className="grid gap-5">
        <div className="grid gap-x-8 gap-y-5 sm:grid-cols-3">
        {server.memoryUsed !== null && server.memoryTotal !== null
          ? <Meter label="Memory" value={server.memoryUsed} max={server.memoryTotal} low={server.memoryTotal * 0.8} high={server.memoryTotal * 0.9} optimum={0} aria-valuetext={`${usedPercent(server.memoryUsed, server.memoryTotal)}% · ${formatBytes(server.memoryUsed)} of ${formatBytes(server.memoryTotal)}`} />
          : <p className="fx-hint">Memory: this server does not report it.</p>}
        {server.diskUsed !== null && server.diskTotal !== null
          ? <Meter label="Disk" value={server.diskUsed} max={server.diskTotal} low={server.diskTotal * 0.8} high={server.diskTotal * 0.9} optimum={0} aria-valuetext={`${usedPercent(server.diskUsed, server.diskTotal)}% · ${formatBytes(server.diskUsed)} of ${formatBytes(server.diskTotal)}`} />
          : <p className="fx-hint">Disk: this server does not report it.</p>}
        {busy !== null
          ? <Meter label="Processors" value={busy} max={100} low={80} high={90} optimum={0} aria-valuetext={`${busy}% busy`} />
          : <p className="fx-hint">Processors: this server does not report its load.</p>}
        </div>
        <KeyFacts
          columns={2}
          items={[
            { label: "Running for", value: serverUp, figure: true, sub: server.cpus === null ? "Since its last restart" : `${count(server.cpus, "processor")}, since its last restart` },
            { label: "Load, 1, 5 and 15 minutes", value: server.loads ? server.loads.map(n => n.toFixed(2)).join("  ·  ") : server.load === null ? null : server.load.toFixed(2), figure: true, sub: server.cpus === null ? undefined : `Under ${server.cpus} is comfortable` },
          ]}
        />
      </div>
    </CardBody>
  </Card>;

  return <div className="admin-page">
    {/* The same heading as every other page: the figures sit under it, not in it ("the top bar is
        taking too much vertical space"). */}
    <AdminPageHeader title={admin.orgName} description={demo ? "Your suite and who uses each product." : "Your suite and the server it runs on."} actions={<>
      <Link href="/connections" className={buttonClass({ variant: "secondary" })}><Icon name="plug" />Connect your assistant</Link>
      {canWrite && <Link href="/invitations" className={buttonClass({ variant: "primary" })}><Icon name="user-plus" />Invite someone</Link>}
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

    {/* What is broken leads as alerts above; the rest of what needs a person is here. Quiet when nothing does. */}
    {demo ? null : later.length
      ? <Card id="attention">
        <CardHeader title={urgent.length ? "Also needs your attention" : "Needs your attention"} ruled />
        <ul aria-label="Things that need your attention">
          {later.map(item => <li key={item.id}><SettingsRow href={item.href} icon={<Icon name={ATTENTION_ICON[item.tone]} />} label={item.title} hint={item.detail}><span className="max-sm:hidden">{item.action}</span></SettingsRow></li>)}
        </ul>
      </Card>
      : !starting && !urgent.length && <Alert tone="success" title="Nothing needs you">Every product answers, sign-in is set up and the server has room.</Alert>}

    {figures}

    {/* The demo never leaves "starting" (it has no way to sign in but its door), and the week is what it is there to show. */}
    {(!starting || demo) && business.length > 0 && <section id="business" className="grid gap-3" aria-label="This week across your products">
      <SectionHead title="This week across your products" aside={`Last ${BUSINESS_DAYS} days`} />
      <Tiles label="This week across your products" layout="hero" pairs>
        {business.map(figure => <Figure key={figure.type} name={figure.label} value={figure.total} unit={figure.unit} detail={productName(figure.app)}>
          <Sparkline label={`${figure.label} a day, last ${BUSINESS_DAYS} days`} values={figure.daily} width={120} height={24} />
        </Figure>)}
      </Tiles>
    </section>}

    <Card id="products">
        <CardHeader title="Products" actions={<Link href="/products" className={buttonClass({ variant: "ghost", size: "sm" })}>Manage<Icon name="arrow-right" /></Link>} ruled />
        <Table embedded caption="Installed products" density="compact" stack="line">
          <THead><Tr><Th>Product</Th><Th>Status</Th><Th>Version</Th><Th numeric>Have access</Th><Th numeric>Signed in</Th><Th numeric>{`AI spend, ${OVERVIEW_DAYS} days`}</Th></Tr></THead>
          <TBody>
            {products.map(product => {
              const use = productUse(numbers, product.id);
              return <Tr key={product.id}>
                <Td><IdentCell lead={<AppMark appId={product.id} className="size-8" />} title={product.name} /></Td>
                <Td end><Chip tone={product.state === "connected" ? "success" : product.state === "attention" ? "warning" : "neutral"}>{product.state === "connected" ? "Running" : product.statusLabel}</Chip></Td>
                <Td>{buildLabel(product.mirror?.build ?? null)?.replace(/^Version /, "") ?? "—"}</Td>
                <Td numeric>{use.access}{phone("with access")}</Td>
                <Td numeric>{use.signedIn}{phone("signed in")}</Td>
                <Td numeric>{APP_AI_TIERS[product.id].length ? formatMicroUsd(use.aiCostMicroUsd) : "None"}{phone("AI")}</Td>
              </Tr>;
            })}
          </TBody>
        </Table>
        {products.length === 0 && <CardBody><EmptyState title="No product has reported yet" hint="Products the server names but Admin cannot reach yet are listed on Products, with what each needs." action={<Link href="/products" className={buttonClass({ variant: "secondary", size: "sm" })}>Open Products</Link>} /></CardBody>}
      </Card>

    {/* The machine: its three meters in a row, then what else it says. The demo's visitor never sees the box it runs on. */}
    {!demo && serverCard}

    <Card>
      <CardHeader title="Recent sign-ins" actions={<Link href="/people" className={buttonClass({ variant: "ghost", size: "sm" })}>All people<Icon name="arrow-right" /></Link>} ruled />
      {logins.length
        ? <List label="Recent sign-ins" variant="dense">{logins.map(person => <ListItem key={person.id} href={`/people/${person.id}`} lead={<Avatar name={person.name ?? person.email} />} title={person.name ?? person.email} trail={person.status === "active" ? <LocalTime at={person.lastLoginAt!} format="relative" /> : <span className="flex items-center gap-2"><Chip tone="danger">Suspended</Chip><LocalTime at={person.lastLoginAt!} format="relative" /></span>} />)}</List>
        : <CardBody><EmptyState title="No sign-ins yet" hint="People appear here after signing in to the suite." /></CardBody>}
    </Card>
  </div>;
}
