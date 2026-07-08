import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StringEnum } from "@earendil-works/pi-ai";
import {
  type ExtensionAPI,
  type SessionEntry,
  type TurnEndEvent,
  withFileMutationQueue,
} from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
  buildMemoryContext,
  formatMemoryEntryLocation,
  hashMemoryContent,
  type MemoryEntryReference,
  type MemoryKind,
  replaceMemoryEntry,
  resolveMemoryDir,
  timestampLabelFromFileName,
  writeMemoryEntry,
} from "./memory.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const IGNORED_CONTEXT_CUSTOM_TYPES = new Set(["latest-memory"]);

interface MemoryWriteDetails {
  target: MemoryKind;
  timestamp: string;
  path: string;
  content: string;
  replace?: string;
}

interface LatestMemoryDetails {
  version: 1;
  entries: MemoryEntryReference[];
}

interface LatestMemoryMessage {
  customType: "latest-memory";
  content: string;
  display: false;
  details: LatestMemoryDetails;
}

export default function piMemory(pi: ExtensionAPI): void {
  let hadToolCallThisRun = false;

  pi.on("agent_start", () => {
    hadToolCallThisRun = false;
  });

  pi.on("tool_execution_start", () => {
    hadToolCallThisRun = true;
  });

  pi.registerTool({
    name: "memory_write",
    label: "Memory Write",
    description:
      "Write persistent memory: append/replace long-term entries in MEMORY.md or write daily entries.",
    promptSnippet: "Write persistent daily or long-term memory entries",
    promptGuidelines: [
      "Use memory_write for durable facts, decisions, preferences, and day-to-day session notes that should persist across conversations.",
    ],
    parameters: Type.Object({
      target: StringEnum(["long-term", "daily"] as const, {
        description:
          "Write durable facts/preferences to long-term memory; write session/day notes to daily memory.",
      }),
      content: Type.String({
        description: "Memory entry content to store as Markdown.",
      }),
      replace: Type.Optional(
        Type.String({
          description:
            "Existing entry id to replace. For long-term, use an id from MEMORY.md / memory-read list (legacy timestamp filenames also work). For daily, use the entry filename, for example 2026-07-05-09-30-41.md. Omit to create a new entry.",
        }),
      ),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const root = await resolveMemoryDir(ctx.cwd);
      const replace = params.replace?.trim();
      const entry = await withFileMutationQueue(root, async () =>
        replace
          ? replaceMemoryEntry(root, params.target, replace, params.content)
          : writeMemoryEntry(root, params.target, params.content),
      );
      const action = replace ? "Replaced" : "Wrote";
      const timestamp = timestampLabelFromFileName(entry.fileName);
      const location = formatMemoryEntryLocation(entry.path, timestamp);

      return {
        content: [
          {
            type: "text",
            text: `${action} ${params.target} memory entry: ${location}`,
          },
        ],
        details: {
          target: params.target,
          timestamp,
          path: entry.path,
          content: entry.content.trimEnd(),
          replace,
        } satisfies MemoryWriteDetails,
      };
    },
    renderCall(args, theme, context) {
      if (!context.isPartial) return new Container();
      return new Text(
        theme.fg("toolTitle", theme.bold("memory_write ")) +
          theme.fg("muted", args.target),
        0,
        0,
      );
    },
    renderResult(result, _options, theme) {
      const details = result.details as MemoryWriteDetails | undefined;
      if (!details) {
        const firstContent = result.content[0];
        return new Text(
          firstContent?.type === "text" ? firstContent.text : "",
          0,
          0,
        );
      }

      const header = `${theme.fg("toolTitle", theme.bold("memory_write "))}${theme.fg("muted", details.target)} ${theme.fg("dim", details.path)}`;
      const content = `<!-- ${details.timestamp} -->\n${details.content}`
        .split("\n")
        .map((line) => theme.fg("toolOutput", line))
        .join("\n");

      return new Text(`${header}\n${content}`, 0, 0);
    },
  });

  pi.on("before_agent_start", async (_event, ctx) => {
    const branch = ctx.sessionManager.getBranch();
    const previousInjections = collectLatestMemoryInjections(branch);
    const incrementalMemoryInjection =
      previousInjections.found &&
      !hasCompactionAfterLatestMemoryInjection(branch);
    const context = await buildMemoryContext(PACKAGE_ROOT, ctx.cwd, {
      incrementalOptions: incrementalMemoryInjection
        ? {
            exclude: [
              ...previousInjections.entries,
              ...collectMemoryWriteEntries(branch),
            ],
          }
        : undefined,
    });
    const message = createLatestMemoryMessage(context);
    if (!message) return;

    return { message };
  });

  pi.on("session_compact", async (event, ctx) => {
    if (event.reason !== "manual" && !event.willRetry) return;

    const context = await buildMemoryContext(PACKAGE_ROOT, ctx.cwd);
    const message = createLatestMemoryMessage(context);
    if (!message) return;

    pi.sendMessage(
      message,
      event.willRetry ? { deliverAs: "steer" } : undefined,
    );
  });

  pi.on("turn_end", async (event, ctx) => {
    if (isAbortedTurn(event.message)) return;
    if (event.toolResults.length > 0) {
      hadToolCallThisRun = true;
      return;
    }
    if (!hadToolCallThisRun) return;
    if (ctx.hasPendingMessages()) return;
    if (isCurrentRunMemoryPrompt(ctx.sessionManager.getBranch())) return;

    pi.sendMessage(
      {
        customType: "memory-prompt",
        content:
          "Do you have anything to write to memory, either long-term or daily? If you do, use the `memory_write` tool, without commenting on it. If you do not, don't do or say anything. In any case, do not comment on the process of memory itself.",
        display: false,
      },
      {
        deliverAs: "followUp",
        triggerTurn: true,
      },
    );
  });
}

function isAbortedTurn(message: TurnEndEvent["message"]): boolean {
  return message.role === "assistant" && message.stopReason === "aborted";
}

function isCurrentRunMemoryPrompt(entries: SessionEntry[]): boolean {
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];

    if (entry.type === "message") {
      const message = entry.message;
      if (
        message.role === "assistant" ||
        message.role === "toolResult" ||
        message.role === "bashExecution"
      )
        continue;
      if (
        message.role === "custom" &&
        IGNORED_CONTEXT_CUSTOM_TYPES.has(message.customType)
      )
        continue;
      return (
        message.role === "custom" && message.customType === "memory-prompt"
      );
    }

    if (entry.type === "custom_message") {
      if (IGNORED_CONTEXT_CUSTOM_TYPES.has(entry.customType)) continue;
      return entry.customType === "memory-prompt";
    }
  }

  return false;
}

function createLatestMemoryMessage(context: {
  content: string;
  entries: MemoryEntryReference[];
}): LatestMemoryMessage | undefined {
  if (!context.content.trim()) return undefined;

  return {
    customType: "latest-memory",
    content: context.content,
    display: false,
    details: {
      version: 1,
      entries: context.entries,
    },
  };
}

function hasCompactionAfterLatestMemoryInjection(
  entries: SessionEntry[],
): boolean {
  let sawCompaction = false;

  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (isLatestMemoryInjectionEntry(entry)) return sawCompaction;
    if (entry.type === "compaction") sawCompaction = true;
  }

  return sawCompaction;
}

function isLatestMemoryInjectionEntry(entry: SessionEntry): boolean {
  if (entry.type === "custom_message") {
    return entry.customType === "latest-memory";
  }

  if (entry.type !== "message") return false;
  const message = entry.message;
  return message.role === "custom" && message.customType === "latest-memory";
}

function collectLatestMemoryInjections(entries: SessionEntry[]): {
  found: boolean;
  entries: MemoryEntryReference[];
} {
  const references: MemoryEntryReference[] = [];
  let found = false;

  for (const entry of entries) {
    if (entry.type === "custom_message") {
      if (entry.customType !== "latest-memory") continue;
      found = true;
      references.push(
        ...referencesFromLatestMemoryEntry(entry.details, entry.content),
      );
      continue;
    }

    if (entry.type !== "message") continue;
    const message = entry.message;
    if (message.role !== "custom" || message.customType !== "latest-memory") {
      continue;
    }

    found = true;
    references.push(
      ...referencesFromLatestMemoryEntry(message.details, message.content),
    );
  }

  return { found, entries: references };
}

function referencesFromLatestMemoryEntry(
  details: unknown,
  content: unknown,
): MemoryEntryReference[] {
  const detailedReferences = referencesFromLatestMemoryDetails(details);
  if (detailedReferences) return detailedReferences;
  return referencesFromInjectedMemoryContent(content);
}

function referencesFromLatestMemoryDetails(
  details: unknown,
): MemoryEntryReference[] | undefined {
  if (!isObject(details) || !Array.isArray(details.entries)) return undefined;

  const references: MemoryEntryReference[] = [];
  for (const entry of details.entries) {
    if (!isObject(entry)) continue;
    if (!isMemoryKind(entry.target) || typeof entry.timestamp !== "string") {
      continue;
    }

    references.push({
      target: entry.target,
      timestamp: entry.timestamp,
      path: typeof entry.path === "string" ? entry.path : undefined,
      contentHash:
        typeof entry.contentHash === "string" ? entry.contentHash : undefined,
    });
  }

  return references;
}

function collectMemoryWriteEntries(
  entries: SessionEntry[],
): MemoryEntryReference[] {
  const references: MemoryEntryReference[] = [];

  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (
      message.role !== "toolResult" ||
      message.toolName !== "memory_write" ||
      message.isError
    ) {
      continue;
    }

    const details = message.details;
    if (!isObject(details)) continue;
    if (!isMemoryKind(details.target)) continue;

    const timestamp = memoryWriteDetailsTimestamp(details);
    if (!timestamp) continue;

    references.push({
      target: details.target,
      timestamp,
      path: typeof details.path === "string" ? details.path : undefined,
      contentHash:
        typeof details.content === "string"
          ? hashMemoryContent(details.content)
          : undefined,
    });
  }

  return references;
}

function memoryWriteDetailsTimestamp(
  details: Record<string, unknown>,
): string | undefined {
  if (typeof details.timestamp === "string") return details.timestamp;
  if (typeof details.fileName === "string") {
    return timestampLabelFromFileName(details.fileName);
  }
  return undefined;
}

const INJECTED_ENTRY_MARKER_PATTERN =
  /^<!--\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:-\d+)?)\s*-->\s*$/u;

function referencesFromInjectedMemoryContent(
  content: unknown,
): MemoryEntryReference[] {
  const text = customContentToText(content);
  if (!text) return [];

  const references: MemoryEntryReference[] = [];
  const lines = text.split(/\r?\n/u);
  let target: MemoryKind | undefined;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("## Long-term memory")) {
      target = "long-term";
      continue;
    }
    if (line.startsWith("## Daily memory:")) {
      target = "daily";
      continue;
    }

    const match = INJECTED_ENTRY_MARKER_PATTERN.exec(line);
    if (!match || !target) continue;

    const contentLines: string[] = [];
    for (let j = i + 1; j < lines.length; j += 1) {
      const nextLine = lines[j];
      if (
        INJECTED_ENTRY_MARKER_PATTERN.test(nextLine) ||
        nextLine.startsWith("## Long-term memory") ||
        nextLine.startsWith("## Daily memory:")
      ) {
        break;
      }
      contentLines.push(nextLine);
    }

    references.push({
      target,
      timestamp: match[1],
      contentHash: hashMemoryContent(contentLines.join("\n")),
    });
  }

  return references;
}

function customContentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .flatMap((part) =>
      isObject(part) && part.type === "text" && typeof part.text === "string"
        ? [part.text]
        : [],
    )
    .join("\n");
}

function isMemoryKind(value: unknown): value is MemoryKind {
  return value === "long-term" || value === "daily";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
