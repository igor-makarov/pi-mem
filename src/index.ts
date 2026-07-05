import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StringEnum } from "@earendil-works/pi-ai";
import {
  type ExtensionAPI,
  type SessionEntry,
  withFileMutationQueue,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  buildMemoryContext,
  replaceMemoryEntry,
  resolveMemoryDir,
  writeMemoryEntry,
} from "./memory.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const IGNORED_CONTEXT_CUSTOM_TYPES = new Set(["latest-memory"]);

export default function egoMemory(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "memory_write",
    label: "Memory Write",
    description:
      "Write a persistent memory entry to long-term or daily memory.",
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
            "Existing entry filename to replace in the selected target, for example 2026-07-05-09-30-41.md. Omit to create a new entry.",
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

      return {
        content: [
          {
            type: "text",
            text: `${action} ${params.target} memory entry: ${entry.path}`,
          },
        ],
        details: {
          target: params.target,
          fileName: entry.fileName,
          path: entry.path,
          replace,
        },
      };
    },
  });

  pi.on("before_agent_start", async (_event, ctx) => {
    const context = await buildMemoryContext(PACKAGE_ROOT, ctx.cwd);
    if (!context.trim()) return;

    return {
      message: {
        customType: "latest-memory",
        content: context,
        display: false,
      },
    };
  });

  pi.on("turn_end", async (event, ctx) => {
    if (event.toolResults.length > 0) return;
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
