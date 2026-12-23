import type { Tool } from "./kit";
import { paidAccountTools } from "./paid-accounts";
import { paidAudienceTools } from "./paid-audiences";
import { paidConversionTools } from "./paid-conversions";
import { paidPermissionTools } from "./paid-permission";
import { paidSpendTools } from "./paid-spend";

export const paidTools: readonly Tool[] = [...paidPermissionTools, ...paidAccountTools, ...paidAudienceTools, ...paidConversionTools, ...paidSpendTools];
