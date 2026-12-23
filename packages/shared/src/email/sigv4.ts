/**
 * AWS Signature Version 4 for one request, with `node:crypto` alone: the SDK is a large dependency for four JSON
 * calls. No `process.env`, clock or network here.
 */

import { createHash, createHmac } from "node:crypto";

export interface AwsSignInput {
  method: string;
  /** The whole address, with its query. */
  url: string;
  region: string;
  /** The service's signing name: `ses` for Amazon SES. */
  service: string;
  /** The body exactly as it is sent; empty for a GET. */
  body?: string;
  accessKeyId: string;
  secretAccessKey: string;
  now: Date;
  /** Further headers to sign and send (a `content-type`). `host` and `x-amz-date` are always signed. */
  headers?: Record<string, string>;
}

const hex = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string): Buffer => createHmac("sha256", key).update(data, "utf8").digest();

/** RFC 3986's encoding, as AWS asks: every byte but the unreserved characters. */
function encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** `20150830T123600Z`: the request's time, to the second, in UTC. */
export function amzDate(now: Date): string {
  return now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** The path, each segment encoded once more (every AWS service but S3 asks for it encoded twice). */
function canonicalPath(pathname: string): string {
  if (!pathname || pathname === "/") return "/";
  return pathname
    .split("/")
    .map((segment) => encode(segment))
    .join("/");
}

function canonicalQuery(url: URL): string {
  const pairs: [string, string][] = [];
  url.searchParams.forEach((value, key) => pairs.push([encode(key), encode(value)]));
  pairs.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  return pairs.map(([k, v]) => `${k}=${v}`).join("&");
}

/** The derived signing key: the secret through the day, the region, the service and `aws4_request`. */
export function signingKey(secretAccessKey: string, day: string, region: string, service: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), service), "aws4_request");
}

export interface AwsSigned {
  /** The headers to send: `authorization`, `x-amz-date` and the caller's own (lower case). */
  headers: Record<string, string>;
  /** The canonical request, for a test (never logged: it names no secret, but it is noise). */
  canonicalRequest: string;
  stringToSign: string;
  signature: string;
}

/** Signs one request. */
export function signAwsRequest(input: AwsSignInput): AwsSigned {
  const url = new URL(input.url);
  const date = amzDate(input.now);
  const day = date.slice(0, 8);
  const own: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) own[name.toLowerCase()] = value;
  const signed: Record<string, string> = { ...own, host: url.host, "x-amz-date": date };
  const names = Object.keys(signed).sort();
  const canonicalHeaders = names.map((n) => `${n}:${String(signed[n]).trim().replace(/\s+/g, " ")}\n`).join("");
  const signedHeaders = names.join(";");
  const canonicalRequest = [input.method.toUpperCase(), canonicalPath(url.pathname), canonicalQuery(url), canonicalHeaders, signedHeaders, hex(input.body ?? "")].join("\n");
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", date, scope, hex(canonicalRequest)].join("\n");
  const signature = createHmac("sha256", signingKey(input.secretAccessKey, day, input.region, input.service)).update(stringToSign, "utf8").digest("hex");
  return {
    headers: {
      ...own,
      "x-amz-date": date,
      authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    canonicalRequest,
    stringToSign,
    signature,
  };
}
