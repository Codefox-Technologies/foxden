/**
 * A template's sections are added to the notes prompt, never put in its place, and the recap never sees them,
 * so the summary keeps one shape. "standard" is a stored choice: it keeps a series that went back to plain
 * notes from picking up an older template. No server-only imports, and no zod: the meeting page reads this
 * list.
 */

type NoteSectionFormat = "paragraph" | "list";

interface NoteSection {
  title: string;
  instruction: string;
  format: NoteSectionFormat;
}

export interface NoteTemplate {
  id: string;
  title: string;
  description: string;
  sections: readonly NoteSection[];
}

export const STANDARD_NOTES_ID = "standard";

const ACTIONS = "Commitments as - [ ] checkboxes, each with its owner's name, and a date only when one was said.";

export const NOTE_TEMPLATES: readonly NoteTemplate[] = [
  {
    id: STANDARD_NOTES_ID,
    title: "Standard notes",
    description: "Free-form notes shaped by the conversation and your own notes. The default.",
    sections: [],
  },
  {
    id: "one-to-one",
    title: "One-to-one",
    description: "A manager and a report, or two peers: how things are going, blockers, feedback and follow-ups.",
    sections: [
      {
        title: "Check-in",
        instruction:
          "How each person said things are going: workload, wins and worries. Leave out personal details that do not bear on the work.",
        format: "paragraph",
      },
      { title: "Updates", instruction: "Progress on goals, projects and earlier commitments.", format: "list" },
      {
        title: "Blockers and support",
        instruction: "What is in the way, and what help was asked for or offered.",
        format: "list",
      },
      {
        title: "Feedback",
        instruction: "Feedback given in either direction, attributed to who gave it, in their own terms.",
        format: "list",
      },
      { title: "Growth", instruction: "Career, skills or goals discussed, with any step agreed.", format: "list" },
      { title: "Action items", instruction: ACTIONS, format: "list" },
    ],
  },
  {
    id: "standup",
    title: "Stand-up",
    description: "A team stand-up: what each person finished, what is next, and what is blocked.",
    sections: [
      {
        title: "By person",
        instruction:
          "One bullet per speaker, by name: what they finished, what they are doing next, and any blocker. Essentials only.",
        format: "list",
      },
      { title: "Blockers", instruction: "Every blocker raised, who it blocks, and who offered to clear it.", format: "list" },
      { title: "Decisions", instruction: "Anything agreed, including a change of plan or priority.", format: "list" },
      {
        title: "Follow-ups",
        instruction: "Topics parked for after the stand-up, and who is meeting about each.",
        format: "list",
      },
    ],
  },
  {
    id: "project-sync",
    title: "Project sync",
    description: "A recurring project or delivery meeting: status, risks, decisions and next steps.",
    sections: [
      { title: "Status", instruction: "Where the project stands overall, against its plan or milestones.", format: "paragraph" },
      { title: "Progress", instruction: "What moved since the last sync, grouped by workstream or owner.", format: "list" },
      {
        title: "Risks and issues",
        instruction: "Risks, issues and dependencies, each with its impact and who is handling it.",
        format: "list",
      },
      { title: "Decisions", instruction: "What was decided, with the reason given.", format: "list" },
      { title: "Action items", instruction: ACTIONS, format: "list" },
    ],
  },
  {
    id: "sales-discovery",
    title: "Sales discovery",
    description: "An early call with a prospect: their problem, how they buy, and the next step.",
    sections: [
      {
        title: "Who was there",
        instruction: "The prospect's company and attendees, with each person's role and what they care about.",
        format: "list",
      },
      {
        title: "Pain and current process",
        instruction:
          "The problems they described, how they handle them today, and what that costs them. Use their words where it helps.",
        format: "list",
      },
      {
        title: "Goals and success criteria",
        instruction: "What they want to achieve, and how they would judge a solution.",
        format: "list",
      },
      {
        title: "Decision process",
        instruction: "Who decides, who else is involved, and the steps to a purchase, including procurement or security review.",
        format: "list",
      },
      {
        title: "Budget and timeline",
        instruction: "Budget, reactions to pricing, deadlines and what drives the timing. Only what was said; never estimate.",
        format: "list",
      },
      {
        title: "Objections and alternatives",
        instruction: "Concerns, objections and other options they mentioned, with how each was answered.",
        format: "list",
      },
      {
        title: "Next steps",
        instruction: `${ACTIONS} Include the next meeting if one was set.`,
        format: "list",
      },
    ],
  },
  {
    id: "client-check-in",
    title: "Client check-in",
    description: "A status meeting with a client: delivery, feedback, issues and what each side promised.",
    sections: [
      {
        title: "Summary",
        instruction: "The state of the engagement in two or three sentences, as the client sees it.",
        format: "paragraph",
      },
      { title: "Delivery", instruction: "What was delivered or moved forward, and what comes next.", format: "list" },
      {
        title: "Client feedback",
        instruction: "Praise, concerns and requests the client raised, attributed to who said them.",
        format: "list",
      },
      {
        title: "Issues and risks",
        instruction: "Open problems, escalations and risks to the relationship, each with its owner.",
        format: "list",
      },
      {
        title: "Commercial",
        instruction: "Scope, renewal, expansion or billing points, if any came up.",
        format: "list",
      },
      { title: "Commitments", instruction: `What each side promised. ${ACTIONS}`, format: "list" },
    ],
  },
  {
    id: "project-kickoff",
    title: "Project kickoff",
    description: "The start of a project or engagement: goals, scope, roles, plan and open questions.",
    sections: [
      { title: "Goals", instruction: "What the project is for, and how success will be measured.", format: "list" },
      { title: "Scope", instruction: "What is in and out of scope, and any assumptions stated.", format: "list" },
      { title: "Roles", instruction: "Who is involved, their role, and who decides what.", format: "list" },
      { title: "Plan and milestones", instruction: "Phases, milestones and dates as agreed.", format: "list" },
      {
        title: "Risks and open questions",
        instruction: "Known risks, dependencies and questions still open, with who will answer each.",
        format: "list",
      },
      { title: "Next steps", instruction: ACTIONS, format: "list" },
    ],
  },
  {
    id: "retrospective",
    title: "Retrospective",
    description: "A retro or post-mortem: what happened, what worked, what did not, and what changes.",
    sections: [
      {
        title: "Context",
        instruction: "The sprint, project or incident under review and how it turned out. For an incident, a brief timeline.",
        format: "paragraph",
      },
      { title: "What went well", instruction: "What worked and is worth keeping.", format: "list" },
      {
        title: "What did not",
        instruction: "Problems and their causes as discussed: what happened and why, without blaming people.",
        format: "list",
      },
      { title: "Lessons", instruction: "What the team said it learned.", format: "list" },
      { title: "Changes", instruction: `Changes agreed for next time. ${ACTIONS}`, format: "list" },
    ],
  },
  {
    id: "interview",
    title: "Interview",
    description: "A hiring interview: background, answers by topic, strengths and concerns. No scoring.",
    sections: [
      { title: "Candidate", instruction: "The role, and the candidate's background as they described it.", format: "paragraph" },
      {
        title: "Questions and answers",
        instruction: "Each topic or question asked, with the substance of the answer.",
        format: "list",
      },
      {
        title: "Strengths",
        instruction: "Strengths shown, each with the evidence from the conversation.",
        format: "list",
      },
      {
        title: "Concerns",
        instruction:
          "Gaps or concerns, each with the evidence. Only what the conversation supports. Do not score the candidate or recommend a hiring decision.",
        format: "list",
      },
      { title: "Their questions", instruction: "What the candidate asked, and the answers given.", format: "list" },
      { title: "Next steps", instruction: "The process from here, as stated in the call.", format: "list" },
    ],
  },
];

const BY_ID = new Map(NOTE_TEMPLATES.map((t) => [t.id, t]));

/** "standard" included. */
export function isNoteTemplateId(id: unknown): id is string {
  return typeof id === "string" && BY_ID.has(id);
}

/** Null for no id or an unknown one: the standard notes. */
export function noteTemplate(id: string | null | undefined): NoteTemplate | null {
  return (id && BY_ID.get(id)) || null;
}

const FORMAT_HINT: Record<NoteSectionFormat, string> = {
  paragraph: "a short paragraph",
  list: "bullets",
};

/** `base` unchanged when there is no template or it has no sections. */
export function composeNotesSystemPrompt(base: string, template: NoteTemplate | null): string {
  if (!template || template.sections.length === 0) return base;
  return [
    base,
    "",
    `Structure (the "${template.title}" template): write the notes under these ## headings, in this order.`,
    ...template.sections.map(
      (s, i) => `${i + 1}. ## ${s.title}: ${s.instruction} Write it as ${FORMAT_HINT[s.format]}.`,
    ),
    "",
    "- Use every heading above, in this order, and no other ## heading, except a final " +
      '"## Other notes" for anything important that fits none of them. ### subheadings are fine.',
    "- Put the user's own notes under the heading they belong to; their emphasis still leads.",
    "- When the meeting did not cover a heading, say so in one short line. Never invent content to fill a heading.",
  ].join("\n");
}
