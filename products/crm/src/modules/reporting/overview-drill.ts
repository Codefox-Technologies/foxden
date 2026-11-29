import { sql, type SQLWrapper } from "drizzle-orm";
import { businessTimeZone } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { isTestDeal, isTestCompany, isTestLead } from "@/modules/test-records/service";
import type { TouchSide } from "./outbound-calls";
import type { CallLine } from "@/modules/calls/lines";
import { meetingBookings, netNewLeads, outboundTouches, peopleApproached, touchUnits, type OutreachChannel } from "./outreach";
import { countsConverted } from "./service";
import { getSettings } from "@/modules/settings/registry";
import { LEAD_INVENTORY_STAGES } from "@/modules/leads/inventory";
import { stagePart, type StagePart } from "@/modules/leads/progression";
import { dealsInPeriod, leadsInPeriod, movement, overviewStageWord, type CountMode } from "./overview-progress";
import { datedMeetings, type DatedMeetingList } from "@/modules/funnel/service";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { stageSql } from "@/modules/leads/stage-sql";
import { stepLabels } from "@/modules/milestones/pipeline-steps";
import { dateLocale } from "@/common/date-format";
export const OVERVIEW_DRILLS = ["calls","connected_calls","pipeline_calls","unattributed_calls","all_calls","emails","outreach_emails","pipeline_emails","unattributed_emails","linkedin","outreach_linkedin","pipeline_linkedin","unattributed_linkedin","outreach_attempts","people_approached","people_outreach","people_pipeline","first_contacts","follow_ups","net_new_leads","bookings","outreach_bookings","pipeline_bookings","unattributed_bookings","meetings_to_sit","meetings_sat","meetings_no_show","meeting_outcomes","meetings_not_marked","meetings_to_come","pipeline","won","lost","paper","lead_stage","leads_to_date","deal_stage","added","moved","leads_captured","leads_decided"] as const;
export type OverviewDrill = typeof OVERVIEW_DRILLS[number];
interface OverviewDrillInput { metric: OverviewDrill; from: Date; to: Date; ownerId?: string; pipeline?: string; stage?: string; leadSource?: string; region?: string; /** leads_to_date with `stage`: only the leads in this part of it (`stagePart`). */ part?: StagePart; mode?: CountMode; limit?: number; offset?: number; /** The clock "not marked yet" is read against; the Overview's own when given. */ now?: Date }
interface OverviewDrillRow { id:string; name:string; href:string|null; at:string|null; detail:string; amount?:string|null; currency?:string|null; fromStage?:string|null }

/** The Meetings section's lists (`datedMeetings`): meetings dated in the dates, one row each naming its people. */
const MEETING_DRILLS:Partial<Record<OverviewDrill,DatedMeetingList>>={
  meetings_to_sit:"to_sit",meetings_sat:"sat",meetings_no_show:"missed",meeting_outcomes:"decided",meetings_not_marked:"not_recorded",meetings_to_come:"upcoming",
};

/**
 * The stage a lost opportunity fell off from: the one it left on its latest
 * move to Closed lost, read from its audited stage moves. Null when no move
 * was recorded (created straight into Closed lost, or before the audit trail).
 */
export const lostFromStageId = (deal: SQLWrapper) => sql`(SELECT lost_ae.before->>'stageId' FROM audit_events lost_ae
  WHERE lost_ae.entity_type = 'deal' AND lost_ae.entity_id = ${deal} AND lost_ae.action = 'deal.stage_changed' AND lost_ae.after->>'status' = 'lost'
  ORDER BY lost_ae.created_at DESC, lost_ae.id DESC LIMIT 1)`;

/**
 * The drills that list outbound touches: the channel (none: the channels
 * outreach_channels counts) and the side (`touchSide`; none: every side) each
 * lists. `calls` and `connected_calls` are outreach, as their tiles count them.
 */
const TOUCH_DRILLS: Partial<Record<OverviewDrill,{channel?:OutreachChannel;side?:TouchSide;connected?:true}>>={
  calls:{channel:"calls",side:"outreach"},connected_calls:{channel:"calls",side:"outreach",connected:true},
  pipeline_calls:{channel:"calls",side:"pipeline"},unattributed_calls:{channel:"calls",side:"unattributed"},all_calls:{channel:"calls"},
  emails:{channel:"emails"},outreach_emails:{channel:"emails",side:"outreach"},pipeline_emails:{channel:"emails",side:"pipeline"},unattributed_emails:{channel:"emails",side:"unattributed"},
  linkedin:{channel:"linkedin"},outreach_linkedin:{channel:"linkedin",side:"outreach"},pipeline_linkedin:{channel:"linkedin",side:"pipeline"},unattributed_linkedin:{channel:"linkedin",side:"unattributed"},
  outreach_attempts:{side:"outreach"},
};
const SIDE_WORD:Record<TouchSide,string>={outreach:"Outreach",pipeline:"Pipeline",unattributed:"Unattributed"};
const CHANNEL_WORD:Record<OutreachChannel,string>={calls:"Call",emails:"Email",linkedin:"LinkedIn"};
const FIRST_TOUCH:Record<OutreachChannel,string>={calls:"call",emails:"email",linkedin:"LinkedIn message"};
/** A call filed on its person by a second or shared number says which, as the timeline does. */
const VIA_WORD:Record<Exclude<CallLine,"mobile">,string>={direct:"via direct line",hq:"via HQ line",company:"via company number"};

/** Every metric opens the same dated and scoped records that produced its count. */
export async function overviewDrill(db: DbOrTx, input: OverviewDrillInput) {
  const from=input.from.toISOString(),to=input.to.toISOString();
  let rows:OverviewDrillRow[]=[];
  // Fell off: how many fell from each stage, over every row rather than the page shown.
  let byStage:Array<{stage:string|null;count:number}>|undefined;
  if(MEETING_DRILLS[input.metric]) {
    // The meetings the Meetings section counts, by the day each sits, one row each naming its people.
    const {lists}=await datedMeetings(db,input,input.now);
    rows=lists[MEETING_DRILLS[input.metric]!].map(r=>({id:r.id,name:r.name,href:r.href&&`${r.href}#meetings`,at:r.at??null,detail:r.detail??""}));
  } else if(TOUCH_DRILLS[input.metric]) {
    // The touches behind a tile, from the same rows and the same side rule it counts (outreach.ts).
    const want=TOUCH_DRILLS[input.metric]!;
    const [touches,{outreachChannels}]=await Promise.all([outboundTouches(db,input),getSettings(db)]);
    for(const t of touchUnits(touches)) {
      if(want.channel?t.channel!==want.channel:!outreachChannels.includes(t.channel)) continue;
      if((want.side&&t.side!==want.side)||(want.connected&&!t.connected)) continue;
      const what=t.channel==="calls"?`${(t.detail??"Outcome not recorded").replaceAll("_"," ")} · ${t.talkSecs}s talk time${t.via&&t.via!=="mobile"?` · ${VIA_WORD[t.via]}`:""}`:t.detail??(t.channel==="emails"?"Sent email":"LinkedIn message");
      rows.push({id:t.id,name:t.name,href:t.leadId?`/leads/${t.leadId}${t.channel==="calls"?"":"#timeline"}`:null,at:t.at.toISOString(),
        detail:[want.channel?null:CHANNEL_WORD[t.channel],what,want.side?null:SIDE_WORD[t.side]].filter(Boolean).join(" · ")});
    }
  } else if(input.metric.startsWith("people_")||input.metric==="first_contacts"||input.metric==="follow_ups") {
    // The people behind People approached, each once, on the side of their latest touch in the dates.
    const [touches,{outreachChannels}]=await Promise.all([outboundTouches(db,input),getSettings(db)]);
    const side=input.metric==="people_outreach"?"outreach":input.metric==="people_pipeline"?"pipeline":null;
    for(const p of peopleApproached(touches,outreachChannels)) {
      if((side&&p.side!==side)||(input.metric==="first_contacts"&&!p.firstContact)||(input.metric==="follow_ups"&&p.firstContact)) continue;
      rows.push({id:p.contactId,name:p.name,href:p.leadId?`/leads/${p.leadId}#timeline`:`/contacts/${p.contactId}`,at:p.at.toISOString(),
        detail:[side?null:SIDE_WORD[p.side],p.firstContact?"First contact":"Followed up",p.channels.map(c=>CHANNEL_WORD[c]).join(", ")].filter(Boolean).join(" · ")});
    }
  } else if(input.metric==="net_new_leads") {
    // Net-new leads processed (Bastian): each lead once, at the first touch that processed it.
    rows=(await netNewLeads(db,input)).map(r=>({id:r.leadId,name:r.name,href:`/leads/${r.leadId}#timeline`,at:r.at.toISOString(),detail:`First touch: ${FIRST_TOUCH[r.channel]}`}));
  } else if(input.metric.endsWith("bookings")) {
    // Outreach's Meetings booked, all or one side (Bastian), dated the day each was booked, saying the day it sits.
    const side=input.metric==="bookings"?null:input.metric==="outreach_bookings"?"outreach":input.metric==="pipeline_bookings"?"pipeline":"unattributed";
    const day=new Intl.DateTimeFormat(dateLocale(),{day:"numeric",month:"short",year:"numeric",timeZone:businessTimeZone()});
    const word:Record<TouchSide,string>={outreach:"Booked from outreach",pipeline:"Booked in the pipeline",unattributed:"Booked with no lead yet"};
    rows=(await meetingBookings(db,input)).filter(b=>!side||b.side===side).map(b=>({id:b.leadId,name:b.name,href:`/leads/${b.leadId}#meetings`,at:b.at.toISOString(),
      detail:`${word[b.side]} · ${b.sitsAt?`sits ${day.format(b.sitsAt)}`:"no meeting added yet"}`}));
  } else if(input.metric==="paper") {
    // One document per opportunity and step (`stage`, a step `paperSteps` names, such as nda_sent), at its first
    // record, however it was recorded (Bastian): Fennec's own paper sent from Fennec or from Corsac, or
    // marked by hand on the opportunity, never two for one document.
    const [data,words]=await Promise.all([db.execute<Record<string,unknown>>(sql`
      SELECT * FROM (
        SELECT DISTINCT ON(coalesce(m.deal_id,m.proof_ref,m.id)) m.id,m.happened_at AS at,m.deal_id,m.lead_id,coalesce(d.title,co.name,'Recorded document') name
        FROM pipeline_milestones m LEFT JOIN deals d ON d.id=m.deal_id LEFT JOIN companies co ON co.id=m.company_key
        WHERE m.step=${input.stage??""} AND m.voided_at IS NULL AND m.proof<>'filled_in'
          AND NOT ${isTestCompany(sql`m.company_key`)} AND NOT ${isTestLead(sql`m.lead_id`)} AND NOT ${isTestDeal(sql`m.deal_id`)}
          AND ${input.ownerId?sql`m.owner_id=${input.ownerId}`:sql`TRUE`}
        ORDER BY coalesce(m.deal_id,m.proof_ref,m.id),m.happened_at,m.id
      ) first WHERE at>=${from}::timestamptz AND at<${to}::timestamptz`),stepLabels(db)]);
    rows=data.map(r=>({id:String(r.id),name:String(r.name),href:r.deal_id?`/deals/${r.deal_id}#milestones`:r.lead_id?`/leads/${r.lead_id}`:null,at:new Date(r.at as string).toISOString(),detail:words.get(input.stage??"")??input.stage??""}));
  } else if(input.metric==="lead_stage"||input.metric==="leads_to_date") {
    // The leads behind a Lead progress number, or a Leads to date one (the dates do not apply), filtered as its card is.
    const mode=input.mode??"cumulative",[{leadStageLabels},leads]=await Promise.all([getSettings(db),leadsInPeriod(db,{...input,mode})]);
    for(const lead of leads) {
      if((input.leadSource&&lead.source!==input.leadSource)||(input.region&&lead.region!==input.region)) continue;
      const steps=input.metric==="leads_to_date"?lead.toDate:lead.steps;
      // One part of a stage to date (Bastian): "4 dropped out" lists those four.
      if(input.part&&input.metric==="leads_to_date"&&input.stage&&stagePart(input.stage,lead.stage,[...steps.keys()])!==input.part) continue;
      const at=input.stage?steps.get(input.stage as never):[...steps.values()].sort((a,b)=>b.getTime()-a.getTime())[0];
      if(at) rows.push({id:lead.id,name:lead.name,href:`/leads/${lead.id}`,at:at.toISOString(),detail:LEAD_INVENTORY_STAGES.filter(step=>steps.has(step)).map(step=>overviewStageWord(leadStageLabels,step)).join(" · ")});
    }
  } else if(input.metric==="leads_captured"||input.metric==="leads_decided") {
    // The leads behind Reports' Leads tab, by the predicates of leadsFunnel (captured in the dates, standing
    // as of today) and leadDecisions (converted or disqualified in the dates); `stage` names one bucket.
    const window=(col:string)=>sql`${sql.raw(col)}>=${from}::timestamptz AND ${sql.raw(col)}<${to}::timestamptz`;
    // Converted is per opportunity, as the Leads tab counts it (`countsConverted`).
    const bucket=input.stage===STAGE_KEY.converted?countsConverted("l"):input.stage===STAGE_KEY.disqualified?sql`l.status=${stageSql("disqualified")}`
      :input.stage==="in_progress"?sql`l.status NOT IN (${stageSql("converted")},${stageSql("disqualified")})`:sql`TRUE`;
    const dated=input.metric==="leads_captured"?window("l.created_at")
      :sql`((${countsConverted("l")} AND ${window("l.qualified_at")}) OR (l.status=${stageSql("disqualified")} AND ${window("l.disqualified_at")}))`;
    const [{leadStageLabels},data]=await Promise.all([getSettings(db),db.execute<Record<string,unknown>>(sql`
      SELECT l.id,l.status::text AS status,
        coalesce(nullif(trim(concat_ws(' ',ct.first_name,ct.last_name)),''),co.name,l.id) AS name,
        ${input.metric==="leads_captured"?sql`l.created_at`:sql`coalesce(l.qualified_at,l.disqualified_at)`} AS at
      FROM leads l LEFT JOIN contacts ct ON ct.id=l.contact_id LEFT JOIN companies co ON co.id=coalesce(l.company_id,ct.company_id)
      WHERE ${dated} AND ${bucket} AND NOT ${isTestLead(sql`l.id`)}
        AND ${input.ownerId?sql`l.owner_id=${input.ownerId}`:sql`TRUE`}`)]);
    rows=data.map(r=>({id:String(r.id),name:String(r.name),href:`/leads/${r.id}`,at:new Date(r.at as string).toISOString(),detail:overviewStageWord(leadStageLabels,String(r.status))}));
  } else if(input.metric==="deal_stage"||input.metric==="added"||input.metric==="moved") {
    // One row per opportunity (per move, for cumulative Moved), never one per person converted into it.
    const mode=input.mode??"cumulative",{deals,stages}=await dealsInPeriod(db,{...input,mode});
    const name=(id:string|null)=>(id&&stages.get(id)?.name)||"Stage not recorded";
    const pipelineOf=new Map([...stages.values()].map(s=>[s.pipelineId,s.pipelineSlug]));
    const stageId=[...stages.values()].find(s=>s.slug===input.stage&&(!input.pipeline||s.pipelineSlug===input.pipeline))?.id;
    for(const deal of deals) {
      if(input.pipeline&&pipelineOf.get(deal.pipelineId)!==input.pipeline) continue;
      const base={name:deal.title,href:`/deals/${deal.id}`,amount:deal.value??"0",currency:deal.currency};
      const now=deal.stageId!==stageId?` · now ${name(deal.stageId)}`:"";
      if(input.metric==="deal_stage") { const at=stageId&&deal.stages.get(stageId); if(at) rows.push({id:deal.id,...base,at:at.toISOString(),detail:`${name(stageId!)}${now}`}); }
      else if(input.metric==="added") { if(movement(deal,mode).added) rows.push({id:deal.id,...base,at:deal.createdAt.toISOString(),detail:`Opened in ${name(deal.openedIn)}`}); }
      else if(mode==="cumulative") for(const move of deal.moves) rows.push({id:move.id,...base,at:move.at.toISOString(),detail:`${name(move.from)} → ${name(move.to)}`});
      else if(movement(deal,mode).moved) rows.push({id:deal.id,...base,at:(deal.moves.at(-1)?.at??input.to).toISOString(),detail:`${name(deal.stageAtStart)} → ${name(deal.stageAtEnd)}`});
    }
  } else {
    const status=input.metric==="pipeline"?"open":input.metric,lost=status==="lost";
    const data=await db.execute<Record<string,unknown>>(sql`
      SELECT d.id,d.title,d.currency,d.value_centimes,s.name AS stage_name,coalesce(d.won_at,d.lost_at,d.created_at) AS at
        ${lost?sql`,prior.name AS from_stage,prior.position AS from_position`:sql``}
      FROM deals d JOIN pipeline_stages s ON s.id=d.stage_id JOIN pipelines p ON p.id=d.pipeline_id
        ${lost?sql`LEFT JOIN pipeline_stages prior ON prior.id=${lostFromStageId(sql`d.id`)}`:sql``}
      WHERE d.status=${status} AND NOT ${isTestDeal(sql`d.id`)}
        AND ${input.ownerId?sql`d.owner_id=${input.ownerId}`:sql`TRUE`}
        AND ${input.pipeline?sql`p.slug=${input.pipeline}`:sql`TRUE`}
        AND ${input.stage?sql`s.slug=${input.stage}`:sql`TRUE`}
        AND ${status==="open"?sql`TRUE`:sql`coalesce(d.won_at,d.lost_at)>=${from}::timestamptz AND coalesce(d.won_at,d.lost_at)<${to}::timestamptz`}
      ORDER BY d.updated_at DESC,d.id DESC`);
    rows=data.map(r=>({id:String(r.id),name:String(r.title),href:`/deals/${r.id}`,at:new Date(r.at as string).toISOString(),amount:String(r.value_centimes??0),currency:String(r.currency),
      ...(lost?{fromStage:(r.from_stage as string|null)??null,detail:r.from_stage==null?"Fell off from a stage not recorded":`Fell off from ${r.from_stage}`}:{detail:String(r.stage_name)})}));
    if(lost) {
      // In pipeline order, as the card lists them; not recorded last.
      const counts=new Map<string|null,{stage:string|null;count:number;position:number}>();
      for(const r of data) {
        const stage=(r.from_stage as string|null)??null,c=counts.get(stage)??{stage,count:0,position:r.from_position==null?Infinity:Number(r.from_position)};
        c.count+=1; counts.set(stage,c);
      }
      byStage=[...counts.values()].sort((a,b)=>a.position-b.position).map(({stage,count})=>({stage,count}));
    }
  }
  rows.sort((a,b)=>(b.at??"").localeCompare(a.at??"")||a.id.localeCompare(b.id));
  const offset=Math.max(0,input.offset??0),limit=Math.min(200,Math.max(1,input.limit??50));
  return {metric:input.metric,total:rows.length,rows:rows.slice(offset,offset+limit),...(byStage?{byStage}:{})};
}
