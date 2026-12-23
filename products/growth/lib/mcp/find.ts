import { getDb } from "@/lib/db/client";
import { FIND_LIMIT, FIND_QUERY_MAX, findRecords, readQuery } from "@/lib/find/find";
import { answer, READ, refuse, type Tool } from "./kit";

export const FIND_REFUSE = { noWords: "Give the words to look for in a name." } as const;

/** Not the way to list or filter one kind: each kind's own list tool does that. */
const findRecordsTool: Tool = {
  def: {
    name: "find_records",
    title: "Find records by name",
    description:
      "Look up one record by words in its name when its kind is not known, and get its kind, id, state, last day " +
      "changed and page path (archived ones last, at most 8, never a message's words). To list or filter one kind, " +
      "use that kind's own list tool.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          maxLength: FIND_QUERY_MAX,
          description: "The words to look for in a record's name, case aside (three letters or more are usual)",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 20,
          description: `Optional: at most this many matches; ${FIND_LIMIT} when left out, and never more than ${FIND_LIMIT}`,
        },
      },
      required: ["query"],
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    if (!readQuery(args.query)) return refuse(FIND_REFUSE.noWords);
    return answer({ records: await findRecords(getDb(), ctx.user, { query: args.query, limit: args.limit }) });
  },
};

export const findTools: readonly Tool[] = [findRecordsTool];
