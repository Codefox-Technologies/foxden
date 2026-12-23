import { route } from "@/lib/api/rest";
import { cancelReminderOp, listRemindersOp, setReminderOp } from "@/lib/core/reminders/api";

export const dynamic = "force-dynamic";
const query = ({ req }: { req: Request }) => Object.fromEntries(new URL(req.url).searchParams);

export const GET = route(listRemindersOp, { input: query });
export const POST = route(setReminderOp, { body: true });
export const DELETE = route(cancelReminderOp, { input: query });
