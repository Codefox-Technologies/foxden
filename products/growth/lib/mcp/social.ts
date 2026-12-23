import type { Tool } from "./kit";
import { accountTools } from "./social-accounts";
import { calendarTools } from "./social-calendar";
import { draftTools } from "./social-posts";
import { publishTools } from "./social-publish";
import { queueTools } from "./social-queue";
import { noteTools } from "./social-notes";
import { videoTools } from "./social-videos";
import { documentTools } from "./social-documents";

export const socialTools: readonly Tool[] = [...calendarTools, ...accountTools, ...draftTools, ...publishTools, ...queueTools, ...noteTools, ...videoTools, ...documentTools];
