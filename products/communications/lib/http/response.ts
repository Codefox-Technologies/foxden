import { ZodError } from "zod/v3";
import { AppError } from "@/lib/errors";

const JSON_HEADERS = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
};

export function dataResponse(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(JSON_HEADERS);
  // Set-Cookie is the one header that repeats; set() would keep only the last.
  new Headers(init.headers).forEach((value, name) => (name === "set-cookie" ? headers.append(name, value) : headers.set(name, value)));
  return Response.json({ data }, { ...init, headers });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof AppError) {
    return Response.json({ error: { code: error.code, message: error.message } }, {
      status: error.status,
      headers: JSON_HEADERS,
    });
  }
  if (error instanceof ZodError) {
    return Response.json({ error: { code: "invalid_request", message: "Request input is invalid." } }, {
      status: 400,
      headers: JSON_HEADERS,
    });
  }
  return Response.json({ error: { code: "internal_error", message: "The request could not be completed." } }, {
    status: 500,
    headers: JSON_HEADERS,
  });
}

export async function routeResponse(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    return errorResponse(error);
  }
}
