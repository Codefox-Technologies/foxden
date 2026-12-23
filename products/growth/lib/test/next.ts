/**
 * Stand-ins for Next's request functions. Wire them in with `vi.mock("next/headers", async () => (await
 * import("@/lib/test/next")).nextHeaders)` and the same for `next/navigation`.
 */
import { REQUEST_PATH_HEADER } from "@codefox/shared/auth/return-path.ts";

export class Redirect extends Error {
  constructor(readonly url: string) {
    super(`NEXT_REDIRECT ${url}`);
  }
}
export class NotFound extends Error {}

export const jar = {
  cookies: new Map<string, string>(),
  headers: new Map<string, string>(),
  clear() {
    this.cookies.clear();
    this.headers.clear();
  },
};

export const nextHeaders = {
  cookies: async () => ({
    get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name)! } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (value === "" || options?.maxAge === 0) jar.cookies.delete(name);
      else jar.cookies.set(name, value);
    },
    delete: (name: string) => jar.cookies.delete(name),
  }),
  headers: async () => ({ get: (name: string) => jar.headers.get(name.toLowerCase()) ?? null }),
};

export const nextNavigation = {
  usePathname: () => "/",
  redirect: (url: string): never => {
    throw new Redirect(url);
  },
  notFound: (): never => {
    throw new NotFound("not found");
  },
  // A page that draws a client part which asks for the router (the settings menu's links): one that goes nowhere,
  // since nothing a test renders on the server presses a link.
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, prefetch: () => {}, back: () => {}, forward: () => {} }),
};

export const nextCache = { revalidatePath: () => {} };

export async function view(path: string, render: () => unknown): Promise<{ status: number; location: string | null }> {
  jar.headers.set(REQUEST_PATH_HEADER, path);
  try {
    await render();
    return { status: 200, location: null };
  } catch (err) {
    if (err instanceof Redirect) return { status: 307, location: err.url };
    if (err instanceof NotFound) return { status: 404, location: null };
    throw err;
  }
}

export function hop(res: Response): { status: number; location: string | null } {
  const raw = res.headers.get("location");
  if (!raw) return { status: res.status, location: null };
  const url = new URL(raw, "http://localhost:3000");
  return { status: res.status, location: url.origin === "http://localhost:3000" ? `${url.pathname}${url.search}` : url.href };
}

export function formPost(path: string, fields: Record<string, string>): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { origin: "http://localhost:3000", "sec-fetch-site": "same-origin", "x-forwarded-for": "192.0.2.10" },
    body: new URLSearchParams(fields),
  });
}
