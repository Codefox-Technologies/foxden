// The small part of Slack's Block Kit Culpeo posts, and the limits Slack enforces on it
// (spec Appendix A §4 and §8). blockKitProblems is run over every rendered message
// before it is sent, and over every layout in tests: a payload Slack would refuse is
// never posted, and a layout that can outgrow a limit fails the suite instead.

export type MrkdwnText = { type: "mrkdwn"; text: string };
export type PlainText = { type: "plain_text"; text: string };
export type SectionBlock = { type: "section"; block_id?: string; text: MrkdwnText };
export type ContextBlock = { type: "context"; block_id?: string; elements: MrkdwnText[] };
export type ButtonElement = { type: "button"; action_id: string; text: PlainText; value?: string; url?: string };
export type ActionsBlock = { type: "actions"; block_id?: string; elements: ButtonElement[] };
export type Block = SectionBlock | ContextBlock | ActionsBlock;

/** A message as chat.postMessage or an incoming webhook takes it. `text` is what a notification reads. */
export type SlackMessage = { text: string; blocks: Block[]; unfurl_links?: false; unfurl_media?: false };

export const LIMITS = {
  text: 40_000,
  blocks: 50,
  blockId: 255,
  sectionText: 3_000,
  contextElements: 10,
  contextText: 3_000,
  actionsElements: 25,
  buttonText: 75,
  actionId: 255,
  buttonValue: 2_000,
  buttonUrl: 3_000,
} as const;

export function blockKitProblems(message: SlackMessage): string[] {
  const problems: string[] = [];
  if (!message.text.trim()) problems.push("text is empty");
  if (message.text.length > LIMITS.text) problems.push(`text is ${message.text.length} characters`);
  if (message.blocks.length > LIMITS.blocks) problems.push(`${message.blocks.length} blocks`);
  message.blocks.forEach((block, index) => {
    const at = `block ${index} (${block.type})`;
    if (block.block_id !== undefined && (block.block_id.length < 1 || block.block_id.length > LIMITS.blockId)) problems.push(`${at}: block_id length`);
    if (block.type === "section") {
      if (!block.text.text.trim()) problems.push(`${at}: empty text`);
      if (block.text.text.length > LIMITS.sectionText) problems.push(`${at}: text is ${block.text.text.length} characters`);
    } else if (block.type === "context") {
      if (block.elements.length < 1 || block.elements.length > LIMITS.contextElements) problems.push(`${at}: ${block.elements.length} elements`);
      for (const element of block.elements) {
        if (!element.text.trim()) problems.push(`${at}: empty element`);
        if (element.text.length > LIMITS.contextText) problems.push(`${at}: element is ${element.text.length} characters`);
      }
    } else {
      if (block.elements.length < 1 || block.elements.length > LIMITS.actionsElements) problems.push(`${at}: ${block.elements.length} elements`);
      for (const button of block.elements) {
        if (button.text.text.length < 1 || button.text.text.length > LIMITS.buttonText) problems.push(`${at}: button text length`);
        if (button.action_id.length < 1 || button.action_id.length > LIMITS.actionId) problems.push(`${at}: action_id length`);
        if (button.value !== undefined && button.value.length > LIMITS.buttonValue) problems.push(`${at}: button value length`);
        if (button.url !== undefined && button.url.length > LIMITS.buttonUrl) problems.push(`${at}: button url length`);
      }
    }
  });
  return problems;
}
