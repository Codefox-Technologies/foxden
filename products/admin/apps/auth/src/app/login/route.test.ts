import { describe, expect, it, vi } from "vitest";

/** `GET /login` leads to `/signin` on this console's own origin, keeping a safe `next` and dropping anything else. */

vi.mock("@/config/env", () => ({ env: () => ({ APP_ORIGIN: "https://admin.example.com" }) }));

const { GET } = await import("./route");

const go = (path: string) => GET(new Request(`http://0.0.0.0:3000${path}`)).headers.get("location");

describe("GET /login", () => {
  it("sends a person to the sign-in page", () => {
    expect(go("/login")).toBe("https://admin.example.com/signin");
  });

  it("keeps the return path", () => {
    expect(go("/login?next=%2Fpeople%3Fq%3Dx")).toBe("https://admin.example.com/signin?next=%2Fpeople%3Fq%3Dx");
  });

  it("drops a return path to another site, and is never built on the request's address", () => {
    expect(go("/login?next=%2F%2Fevil.example")).toBe("https://admin.example.com/signin");
    expect(go("/login?next=https%3A%2F%2Fevil.example")).toBe("https://admin.example.com/signin");
  });
});
