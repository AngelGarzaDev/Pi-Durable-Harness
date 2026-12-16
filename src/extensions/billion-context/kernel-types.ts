// Ported from billion-context (acp-kernel), https://github.com/ranxianglei/billion-context
// Copyright (c) 2026 ranxianglei, MIT License. PORT: only the pieces the parser needs.

export type MessageRole = "user" | "assistant" | "system" | "tool";

export type MessageContentType = "text" | "tool-call" | "tool-result" | "reasoning";

/** One transcript message as the fold engine sees it (kernel types.ts CoreMessage, subset). */
export interface CoreMessage {
  id: string;
  role: MessageRole;
  contentType: MessageContentType;
  text?: string;
  toolName?: string;
  toolCallId?: string;
  thinkingTokens?: number;
  summaryOfBlockId?: string;
}

/** One range to fold, as the model wrote it (kernel types.ts CompressRangeSpec). */
export interface CompressRangeSpec {
  startRef: string;
  endRef: string;
  summary: string;
  topic?: string;
  compressCallId?: string;
  /** Per-call override for max summary length. */
  summaryMaxChars?: number;
}

/** Cut text to at most maxUnits UTF-16 units without splitting a surrogate pair (kernel truncate.ts). */
export function clampPrefix(text: string, maxUnits: number): string {
  const cut = Math.min(maxUnits, text.length);
  if (cut > 0 && isHighSurrogate(text.charCodeAt(cut - 1))) return text.slice(0, cut - 1);
  return text.slice(0, cut);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}
