import type { Tool } from "./kit";
import { pageDomainTools } from "./page-domain-tools";
import { pageTestTools } from "./page-test-tools";
import { pageTools } from "./page-tools";
import { pampasTools } from "./pampas-tools";
import { qrTools } from "./qr-tools";
import { shortLinkTools } from "./short-link-tools";
import { siteMenuTools } from "./site-menu-tools";

export const pagesTools: readonly Tool[] = [...pageTools, ...pageDomainTools, ...shortLinkTools, ...qrTools, ...pampasTools, ...pageTestTools, ...siteMenuTools];
