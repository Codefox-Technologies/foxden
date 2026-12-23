/**
 * Usage: printf '%s' "$PASSWORD" | npm run set-break-glass -- <admin email>
 * Sets (or replaces) an existing active admin's break-glass password and
 * clears any lockout. The operator path for when no admin can sign in to the
 * app. Reads the password from stdin so it stays out of shell history.
 */
import { setBreakGlassPasswordByOperator } from "@/lib/auth/password";
import { pgClient } from "@/lib/db/client";
import { withCommandTx } from "@/lib/db/tx";

const [email] = process.argv.slice(2);
if (!email) {
  console.error("Usage: printf '%s' \"$PASSWORD\" | npm run set-break-glass -- <admin email>");
  process.exit(1);
}
// No top-level await: tsx runs this package's scripts as CommonJS.
async function main(address: string) {
  let password = "";
  for await (const chunk of process.stdin) password += chunk;
  password = password.replace(/\r?\n$/, "");
  try {
    const id = await withCommandTx((tx) => setBreakGlassPasswordByOperator(tx, address, password));
    console.log(JSON.stringify({ principalId: id }));
  } catch (e) {
    console.error((e as Error).message);
    process.exitCode = 1;
  } finally {
    await pgClient().end();
  }
}
void main(email);
