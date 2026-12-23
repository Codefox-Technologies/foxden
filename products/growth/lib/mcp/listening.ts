import type { Tool } from "./kit";
import { fennecTools } from "./listening-fennec";
import { ideaTools } from "./listening-ideas";
import { inboxTools } from "./listening-inbox";
import { replyTools } from "./listening-replies";
import { sourceTools } from "./listening-sources";
import { supportTools } from "./listening-support";
import { watchTools } from "./listening-watch";

export const listeningTools: readonly Tool[] = [...watchTools, ...sourceTools, ...inboxTools, ...replyTools, ...fennecTools, ...supportTools, ...ideaTools];
