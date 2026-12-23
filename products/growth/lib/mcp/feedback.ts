import type { Tool } from "./kit";
import { reviewTools } from "./reviews";
import { surveyTools } from "./surveys";
import { testimonialTools } from "./testimonials";

export const feedbackTools: readonly Tool[] = [...reviewTools, ...testimonialTools, ...surveyTools];
