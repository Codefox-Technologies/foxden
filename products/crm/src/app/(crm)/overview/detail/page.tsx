import { seesTeam } from "@/modules/auth/sees-team";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { listUsers } from "@/modules/auth/service";
import { overviewDrill, OVERVIEW_DRILLS } from "@/modules/reporting/overview-drill";
import { stepLabels } from "@/modules/milestones/pipeline-steps";
import { enumParam, hrefWith, textParam } from "@codefox/shared/list/params";
import { businessDateString } from "@/common/business-days";
import { getSettings } from "@/modules/settings/registry";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { OVERVIEW_PERIOD_COOKIE, overviewWindow } from "../../overview-window";
import { overviewStageWord } from "@/modules/reporting/overview-progress";
import { STAGE_PART_WORDS, STAGE_PARTS } from "@/modules/leads/progression";
import { weekScope } from "../../week-scope";
import { Card, LinkButton, Pager, Table, Td, formatDateTime } from "@/components/ui";
import { Person } from "@brand/react/Avatar";
import { EmptyState, PageHeader } from "@brand/react/feedback";
import { HeadBand } from "@brand/react/Frame";
import { ReaderTimeline } from "@brand/react/ReaderTimeline";
import { ViewFrame, ViewPane, ViewSwitch } from "@brand/react/ViewSwitch";
import { displayTimeZone } from "@/common/time-zone";
import { formatCentimes } from "@/common/money";
import { pageParam } from "@/lib/pager";
import { dateLocale } from "@/common/date-format";
export const dynamic="force-dynamic";
export const metadata={title:"Overview records"};
const titles: Record<string,string>={calls:"Outreach calls",connected_calls:"Answered outreach calls",pipeline_calls:"Calls to pipeline",unattributed_calls:"Unattributed calls",all_calls:"Outbound calls",emails:"Emails sent",outreach_emails:"Outreach emails",pipeline_emails:"Emails to pipeline",unattributed_emails:"Unattributed emails",linkedin:"LinkedIn messages",outreach_linkedin:"Outreach LinkedIn messages",pipeline_linkedin:"LinkedIn messages to pipeline",unattributed_linkedin:"Unattributed LinkedIn messages",outreach_attempts:"Outreach attempts",people_approached:"People approached",people_outreach:"People approached: outreach",people_pipeline:"People approached: pipeline",first_contacts:"First contacts",follow_ups:"People followed up",net_new_leads:"Net-new leads processed",bookings:"Meetings booked",outreach_bookings:"Meetings booked: outreach",pipeline_bookings:"Meetings booked: pipeline",unattributed_bookings:"Meetings booked: no lead yet",meetings_to_sit:"Meetings to sit",meetings_sat:"Meetings sat",meetings_no_show:"No-shows: did not happen",meeting_outcomes:"Meetings with an outcome",meetings_not_marked:"Meetings not marked yet",meetings_to_come:"Meetings still to come",pipeline:"Open pipeline",won:"Closed Won",lost:"Fell off",paper:"Agreements",lead_stage:"Lead progress",leads_to_date:"Leads to date",deal_stage:"Opportunities",added:"Opportunities added",moved:"Opportunities moved",leads_captured:"Leads captured",leads_decided:"Leads decided"};
const buckets: Record<string,string>={in_progress:"In progress",converted:"Converted",disqualified:"Disqualified"};
/** The numbers that count differently when the Overview counts distinct. */
const COUNTED=new Set(["lead_stage","deal_stage","added","moved"]);
/** These take the Meetings section's whole range: every meeting dated in it, by the day it sits. */
const DATED=new Set(["meetings_to_sit","meetings_sat","meetings_no_show","meeting_outcomes","meetings_not_marked","meetings_to_come"]);
export default async function Detail({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const user=await requireUser(), params=await searchParams;
  const people=seesTeam(user)?await listUsers(db):[];
  const owner=weekScope(user,textParam(params.owner),people);
  const period=overviewWindow(params,new Date(),(await cookies()).get(OVERVIEW_PERIOD_COOKIE)?.value,(await getSettings(db)).fiscalYearStartMonth);
  const metric=enumParam(params.metric,OVERVIEW_DRILLS,"calls"),page=pageParam(params.page);
  // `previous=1`: the stretch before the dates: all of it for the meetings to sit, up to the same point as
  // now for their outcomes (`salesOverview`).
  const shown=textParam(params.previous)==="1"?(metric==="meetings_to_sit"?period.meetings.previous:period.previous)
    :DATED.has(metric)?period.meetings.window:period.window;
  const stage=textParam(params.stage),pipeline=textParam(params.pipeline),leadSource=textParam(params.leadSource),region=textParam(params.region);
  const part=metric==="leads_to_date"&&stage?enumParam(params.part,STAGE_PARTS):undefined;
  const [data,settings,tl,pipelines]=await Promise.all([
    overviewDrill(db,{metric,...shown,ownerId:owner?.id,pipeline,stage,part,leadSource,region,mode:period.mode,offset:(page-1)*50,limit:50}),
    getSettings(db),getTranslations("leads"),metric==="deal_stage"?listPipelinesWithStages(db):[],
  ]);
  // Reports says where to go back to: its own address, never another site's.
  const fromReports=textParam(params.back)?.startsWith("/reports")?textParam(params.back):undefined;
  const back=fromReports??hrefWith("/",{owner:owner?.id,...period.query});
  const other=metric==="calls"?"pipeline_calls":metric==="pipeline_calls"||metric==="unattributed_calls"?"calls":null;
  const otherTotal=other?(await overviewDrill(db,{metric:other,...shown,ownerId:owner?.id,limit:1})).total:0;
  const stageName=(metric==="lead_stage"||metric==="leads_to_date")&&stage?overviewStageWord(settings.leadStageLabels,stage,(slug)=>tl(`statuses.${slug}`))
    :metric==="deal_stage"?pipelines.find(p=>p.slug===pipeline)?.stages.find(s=>s.slug===stage)?.name
    :metric==="leads_captured"||metric==="leads_decided"?buckets[stage??""]
    :metric==="paper"&&stage?(await stepLabels(db)).get(stage)??stage:undefined;
  const day=(date:Date)=>new Intl.DateTimeFormat(dateLocale(),{day:"numeric",month:"short",timeZone:"UTC"}).format(new Date(`${businessDateString(date)}T00:00:00Z`));
  const first=day(shown.from),last=day(new Date(shown.to.getTime()-1));
  const when=metric==="pipeline"?"Current open opportunities":metric==="leads_to_date"?"Every stage reached to date":`${first===last?first:`${first} to ${last}`}${COUNTED.has(metric)?`, ${period.mode}`:DATED.has(metric)?", by the day each sits":metric.endsWith("bookings")?", by the day each was booked":""}`;
  const narrowed=[leadSource&&`Source ${leadSource}`,region&&`Region ${region}`].filter(Boolean).join(" · ");
  const pager=<Pager path="/overview/detail" param="page" page={page} pageSize={50} total={data.total} shown={data.rows.length}/>;
  const tw=await getTranslations("common.views");
  const timeline=DATED.has(metric)&&data.rows.length>0;
  const table=<Table className="table-fixed" footer={pager}><tbody>{data.rows.map(row=><tr key={row.id}><Td><Person name={row.name} size="sm"><span className="font-medium">{row.href?<Link href={row.href} title={row.name} className="hover:text-accent-700">{row.name} ↗</Link>:row.name}</span></Person><span className="fx-cell-sub" title={row.detail??undefined}>{row.detail}</span></Td><Td className="fx-num w-[30%] max-sm:w-[40%]">{row.amount&&row.currency&&<span className="block">{formatCentimes(row.amount,row.currency)}</span>}{row.at&&<span className="fx-cell-sub">{formatDateTime(row.at)}</span>}</Td></tr>)}</tbody></Table>;
  return <ViewFrame storageKey="fennec.overview-meetings.view" defaultView="table"><div className="fit-view mx-auto w-full max-w-[1100px]">
    <HeadBand composition="collection"><PageHeader title={stageName?`${titles[metric]}: ${stageName}${part?`, ${STAGE_PART_WORDS[part]}`:""}`:titles[metric]} description={<>{data.total} {data.total===1?"record":"records"} · {owner?.name??"Whole sales team"} · {when}{narrowed&&` · ${narrowed}`}</>} actions={<>{timeline&&<ViewSwitch words={{view:tw("view"),table:tw("table"),timeline:tw("timeline")}}/>}<LinkButton href={back}>{fromReports?"Back to Reports":"Back to Overview"}</LinkButton></>}>{other&&<Link href={hrefWith("/overview/detail",{owner:owner?.id,...period.query,metric:other})} className="inline-flex items-center gap-1 text-xs font-medium text-accent-700">{otherTotal} {other==="calls"?"outreach calls":"calls to pipeline"}<ArrowUpRight size={14} aria-hidden/></Link>}</PageHeader></HeadBand>
    {data.byStage&&data.rows.length>0&&<Card className="mb-4 overflow-hidden border-t-2 border-t-[var(--fx-accent)]"><div className="border-b border-border px-5 py-3"><h2 className="text-base font-semibold">Where they fell off</h2><p className="mt-0.5 text-xs text-muted-foreground">The stage each sat in before Closed lost, from its stage moves.</p></div><div className="flex flex-wrap divide-x divide-border">{data.byStage.map(s=><div key={s.stage??"-"} className="min-w-32 flex-1 px-5 py-4"><p className="text-sm text-muted-foreground">{s.stage??"Stage not recorded"}</p><p className="mt-1 text-2xl font-semibold tabular-nums" data-metric={`Fell off from ${s.stage??"no stage"}`}>{s.count}</p></div>)}</div></Card>}
    {data.rows.length?(timeline?<><ViewPane view="table">{table}</ViewPane><ViewPane view="timeline"><div className="fx-table-card"><div className="min-h-0 flex-auto overflow-y-auto px-5 py-4"><ReaderTimeline order="descending" groupBy="day" timeZone={displayTimeZone()} zone={false} aria-label={titles[metric]} words={{today:tw("today"),yesterday:tw("yesterday")}} events={data.rows.flatMap(row=>row.at?[{key:row.id,at:row.at,when:formatDateTime(row.at),title:row.href?<Link href={row.href} className="font-medium hover:text-accent-700">{row.name}</Link>:row.name,children:row.detail||undefined}]:[])}/></div><div className="fx-table-foot">{pager}</div></div></ViewPane></>:table):<><EmptyState title="No records in this period" hint="Change the reporting period or person in Overview."/>{pager}</>}
  </div></ViewFrame>;
}
