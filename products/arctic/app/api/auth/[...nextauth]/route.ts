import { handlers } from "@/auth";
import { withAuthBasePath } from "@/lib/auth-request";

// Under a base path Next strips it from the request; Auth.js needs it back (lib/auth-request.ts).
export const GET = (req: Parameters<typeof handlers.GET>[0]) => handlers.GET(withAuthBasePath(req) as typeof req);
export const POST = (req: Parameters<typeof handlers.POST>[0]) => handlers.POST(withAuthBasePath(req) as typeof req);
