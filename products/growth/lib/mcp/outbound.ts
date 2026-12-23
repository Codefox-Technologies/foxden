import type { Tool } from "./kit";
import { outboundEnrolmentTools } from "./outbound-enrolments";
import { outboundHandoverTools } from "./outbound-handover";
import { outboundMailTools } from "./outbound-mail";
import { outboundProspectTools } from "./outbound-prospects";
import { outboundReplyTools } from "./outbound-replies";
import { outboundRuleTools } from "./outbound-rules";
import { outboundSequenceTools } from "./outbound-sequences";
import { outboundTaskTools } from "./outbound-tasks";

export const outboundTools: readonly Tool[] = [...outboundMailTools, ...outboundRuleTools, ...outboundProspectTools, ...outboundSequenceTools, ...outboundEnrolmentTools, ...outboundTaskTools, ...outboundReplyTools, ...outboundHandoverTools];
