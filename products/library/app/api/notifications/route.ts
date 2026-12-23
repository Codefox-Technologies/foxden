import { notificationRoutes } from "@/lib/notifications/inbox";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request) => notificationRoutes().GET(request);
export const POST = (request: Request) => notificationRoutes().POST(request);
export const PATCH = (request: Request) => notificationRoutes().PATCH(request);
export const DELETE = (request: Request) => notificationRoutes().DELETE(request);
