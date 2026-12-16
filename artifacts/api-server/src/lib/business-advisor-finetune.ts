/**
 * Convert Business Advisor chats into OpenAI fine-tune JSONL examples.
 * Training-eligible chats only; skip status/noise turns; redact obvious PII.
 */

export const FINE_TUNE_SYSTEM_PROMPT =
  "You are Ecommerce Guru Business Advisor. Analyze the seller's question and uploaded documents, "
  + "describe what the files show, and give practical prioritized recommendations. "
  + "Do not invent metrics, ASINs, or dates that are not in the provided context.";

export type FineTuneMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type FineTuneExample = {
  messages: FineTuneMessage[];
};

export type ChatTurn = {
  role: string;
  content: string;
};

const SKIP_ASSISTANT_PATTERNS = [
  /reused an existing completed upload/i,
  /same checksum/i,
  /processing now/i,
  /analyzing now/i,
  /received \*\*?.*processing/i,
  /could not process/i,
  /could not confidently classify/i,
  /saved to this workspace.?s memory/i,
  /got it\. i saved this in your workspace chat memory/i,
];

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
/** Phone-like values only — do not redact ISO dates such as 2026-12-10. */
const PHONE_RE = /(?:\+\d[\d\s().-]{7,}\d|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b)/g;
const API_KEY_RE = /\b(?:sk|rk|pk)[-_][A-Za-z0-9_-]{10,}\b/g;
const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/g;

export function redactFineTuneText(text: string): string {
  const dates: string[] = [];
  const protectedText = text.replace(ISO_DATE_RE, (m) => {
    dates.push(m);
    return `__DATE_${dates.length - 1}__`;
  });
  return protectedText
    .replace(EMAIL_RE, "[email]")
    .replace(API_KEY_RE, "[secret]")
    .replace(PHONE_RE, "[phone]")
    .replace(/__DATE_(\d+)__/g, (_, i) => dates[Number(i)] ?? "")
    .replace(/\r\n/g, "\n")
    .trim();
}

export function isNoiseAssistantTurn(content: string): boolean {
  const t = content.trim();
  if (!t) return true;
  return SKIP_ASSISTANT_PATTERNS.some((re) => re.test(t));
}

/**
 * Build one OpenAI chat fine-tune example from a conversation.
 * Returns null when the chat is not usable.
 */
export function chatToFineTuneExample(
  turns: ChatTurn[],
  opts?: { systemPrompt?: string },
): FineTuneExample | null {
  const system = opts?.systemPrompt ?? FINE_TUNE_SYSTEM_PROMPT;
  const cleaned: FineTuneMessage[] = [];

  for (const turn of turns) {
    const role = turn.role === "user" || turn.role === "assistant" || turn.role === "system"
      ? turn.role
      : null;
    if (!role || role === "system") continue;
    const content = redactFineTuneText(String(turn.content ?? ""));
    if (!content) continue;
    if (role === "assistant" && isNoiseAssistantTurn(content)) continue;
    cleaned.push({ role, content });
  }

  // Collapse consecutive same-role turns.
  const collapsed: FineTuneMessage[] = [];
  for (const msg of cleaned) {
    const prev = collapsed[collapsed.length - 1];
    if (prev && prev.role === msg.role) {
      prev.content = `${prev.content}\n\n${msg.content}`;
    } else {
      collapsed.push({ ...msg });
    }
  }

  // Must start with user and end with assistant, with at least one of each.
  while (collapsed.length && collapsed[0]!.role !== "user") collapsed.shift();
  while (collapsed.length && collapsed[collapsed.length - 1]!.role !== "assistant") collapsed.pop();

  const hasUser = collapsed.some((m) => m.role === "user");
  const hasAssistant = collapsed.some((m) => m.role === "assistant");
  if (!hasUser || !hasAssistant || collapsed.length < 2) return null;

  return {
    messages: [{ role: "system", content: system }, ...collapsed],
  };
}

export function examplesToJsonl(examples: FineTuneExample[]): string {
  return examples.map((ex) => JSON.stringify(ex)).join("\n") + (examples.length ? "\n" : "");
}

export function validateFineTuneExample(example: FineTuneExample): string | null {
  if (!Array.isArray(example.messages) || example.messages.length < 3) {
    return "need system + user + assistant";
  }
  if (example.messages[0]?.role !== "system") return "first message must be system";
  if (example.messages[example.messages.length - 1]?.role !== "assistant") {
    return "last message must be assistant";
  }
  for (const m of example.messages) {
    if (!m.content?.trim()) return "empty message content";
    if (m.role !== "system" && m.role !== "user" && m.role !== "assistant") {
      return `invalid role ${m.role}`;
    }
  }
  return null;
}
