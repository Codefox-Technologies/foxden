import { auth } from "@/lib/auth/kit";

/** The address is matched case-insensitively, the exact spelling winning should two accounts differ only by case. */
export const POST = auth.login;
