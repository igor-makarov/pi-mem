import { constants } from "node:fs";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

export type MemoryKind = "long-term" | "daily";

export interface MemoryPaths {
  root: string;
  longTermDir: string;
  dailyDir: string;
}

export interface MemoryEntry {
  kind: MemoryKind;
  fileName: string;
  path: string;
  content: string;
}

const ENTRY_EXTENSION = ".md";
const ENTRY_FILE_PATTERN =
  /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}(?:-\d+)?\.md$/u;

export function expandHome(input: string): string {
  if (input === "~") return homedir();
  if (input.startsWith("~/")) return join(homedir(), input.slice(2));
  return input;
}

export function resolveConfiguredPath(
  input: string,
  projectDir: string,
): string {
  const expanded = expandHome(input);
  return isAbsolute(expanded) ? expanded : resolve(projectDir, expanded);
}

export async function resolveMemoryDir(
  projectDir = process.env.CLAUDE_PROJECT_DIR ?? process.cwd(),
): Promise<string> {
  const envDir = process.env.EGO_MEMORY_DIR;
  if (envDir?.trim()) {
    return resolveConfiguredPath(envDir, projectDir);
  }

  let configuredDir: string | undefined;

  for (const configPath of [
    join(homedir(), ".pi", "agent", "memory.json"),
    join(projectDir, ".pi", "memory.json"),
    join(projectDir, ".pi", "memory.local.json"),
  ]) {
    let raw: string;
    try {
      raw = await readFile(configPath, "utf8");
    } catch (error) {
      if (isMissingOrUnreadableConfig(error)) continue;
      throw error;
    }

    const parsed = JSON.parse(raw) as { memoryDir?: unknown };
    if (typeof parsed.memoryDir === "string" && parsed.memoryDir.trim()) {
      configuredDir = parsed.memoryDir;
    }
  }

  if (!configuredDir) return join(projectDir, "ego-memory");
  return resolveConfiguredPath(configuredDir, projectDir);
}

export function getMemoryPaths(root: string): MemoryPaths {
  return {
    root,
    longTermDir: join(root, "long-term"),
    dailyDir: join(root, "daily"),
  };
}

export function formatDate(date = new Date()): string {
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  return `${year}-${month}-${day}`;
}

export function formatEntryTimestamp(date = new Date()): string {
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  return `${formatDate(date)}-${hours}-${minutes}-${seconds}`;
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export async function writeMemoryEntry(
  root: string,
  kind: MemoryKind,
  content: string,
): Promise<MemoryEntry> {
  const normalized = normalizeContent(content);
  const dir = directoryForKind(getMemoryPaths(root), kind);
  await mkdir(dir, { recursive: true });

  const fileName = await reserveEntryFileName(dir);
  const path = join(dir, fileName);
  await writeFile(path, normalized, { encoding: "utf8", flag: "wx" });

  return { kind, fileName, path, content: normalized };
}

export async function replaceMemoryEntry(
  root: string,
  kind: MemoryKind,
  fileName: string,
  content: string,
): Promise<MemoryEntry> {
  const normalized = normalizeContent(content);
  const normalizedFileName = normalizeEntryFileName(fileName);
  const dir = directoryForKind(getMemoryPaths(root), kind);
  const path = join(dir, normalizedFileName);

  try {
    await access(path, constants.F_OK);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      throw new Error(`No ${kind} memory entry named ${normalizedFileName}`);
    }
    throw error;
  }

  await writeFile(path, normalized, "utf8");
  return { kind, fileName: normalizedFileName, path, content: normalized };
}

export async function readMemoryEntries(
  root: string,
  kind: MemoryKind,
): Promise<MemoryEntry[]> {
  const dir = directoryForKind(getMemoryPaths(root), kind);
  let fileNames: string[];

  try {
    const entries = await readdir(dir, { withFileTypes: true });
    fileNames = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(ENTRY_EXTENSION))
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return [];
    throw error;
  }

  return Promise.all(
    fileNames.map(async (fileName) => {
      const path = join(dir, fileName);
      const content = await readFile(path, "utf8");
      return { kind, fileName, path, content };
    }),
  );
}

export async function readLongTermMemory(root: string): Promise<string> {
  const entries = await readMemoryEntries(root, "long-term");
  return entries.length === 0
    ? "No long-term memory entries."
    : formatEntries(entries);
}

export async function readDailyMemory(
  root: string,
  date = formatDate(),
): Promise<string> {
  const entries = (await readMemoryEntries(root, "daily")).filter((entry) =>
    entry.fileName.startsWith(`${date}-`),
  );
  return entries.length === 0
    ? `No daily entries for ${date}.`
    : formatEntries(entries);
}

export async function listMemoryEntries(root: string): Promise<string> {
  const groups: Array<[label: string, kind: MemoryKind]> = [
    ["long-term", "long-term"],
    ["daily", "daily"],
  ];

  const sections: string[] = [];

  for (const [label, kind] of groups) {
    const entries = await readMemoryEntries(root, kind);
    const lines =
      entries.length === 0
        ? ["  (empty)"]
        : entries.map((entry) => `  ${entry.fileName}`);
    sections.push(`${label}:\n${lines.join("\n")}`);
  }

  return sections.join("\n\n");
}

export async function buildMemoryContext(
  packageRoot: string,
  cwd: string,
): Promise<string> {
  const root = await resolveMemoryDir(cwd);
  const today = formatDate();
  const yesterday = formatDate(addDays(new Date(), -1));
  const cliPrompt = await readFile(
    join(packageRoot, "prompts", "CLI.md"),
    "utf8",
  );

  return [
    cliPrompt.trimEnd(),
    "",
    "### Command paths",
    "",
    "If the command names are not on PATH, run these exact commands via bash:",
    "",
    `- \`memory-read\`: \`node ${JSON.stringify(join(packageRoot, "bin", "memory-read.ts"))}\``,
    `- \`memory-write\`: \`node ${JSON.stringify(join(packageRoot, "bin", "memory-write.ts"))}\``,
    "",
    "---",
    "",
    "## Long-term memory",
    "",
    await readLongTermMemory(root),
    "",
    `## Daily memory: ${today} (today)`,
    "",
    await readDailyMemory(root, today),
    "",
    `## Daily memory: ${yesterday} (yesterday)`,
    "",
    await readDailyMemory(root, yesterday),
  ].join("\n");
}

function directoryForKind(paths: MemoryPaths, kind: MemoryKind): string {
  switch (kind) {
    case "long-term":
      return paths.longTermDir;
    case "daily":
      return paths.dailyDir;
  }
}

async function reserveEntryFileName(dir: string): Promise<string> {
  const timestamp = formatEntryTimestamp();

  for (let suffix = 0; suffix < 10_000; suffix += 1) {
    const fileName =
      suffix === 0 ? `${timestamp}.md` : `${timestamp}-${suffix}.md`;
    const path = join(dir, fileName);

    try {
      await access(path, constants.F_OK);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return fileName;
      throw error;
    }
  }

  throw new Error(`Unable to reserve memory entry filename in ${dir}`);
}

function formatEntries(entries: MemoryEntry[]): string {
  return entries
    .map((entry) => {
      const label = timestampLabelFromFileName(entry.fileName);
      const content = entry.content.trimEnd();
      return `<!-- ${label} -->\n${content}`;
    })
    .join("\n\n");
}

function timestampLabelFromFileName(fileName: string): string {
  if (!ENTRY_FILE_PATTERN.test(fileName))
    return basename(fileName, ENTRY_EXTENSION);
  const [year, month, day, hour, minute, second] = fileName
    .slice(0, -ENTRY_EXTENSION.length)
    .split("-");
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

function normalizeEntryFileName(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) throw new Error("replace entry filename is required");
  if (trimmed !== basename(trimmed)) {
    throw new Error("replace must be a memory entry filename, not a path");
  }

  const withExtension = trimmed.endsWith(ENTRY_EXTENSION)
    ? trimmed
    : `${trimmed}${ENTRY_EXTENSION}`;
  if (!ENTRY_FILE_PATTERN.test(withExtension)) {
    throw new Error(`Invalid memory entry filename: ${trimmed}`);
  }

  return withExtension;
}

function normalizeContent(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) throw new Error("content is required");
  return `${trimmed}\n`;
}

function pad(value: number): string {
  return value.toString().padStart(2, "0");
}

function isMissingOrUnreadableConfig(error: unknown): boolean {
  return (
    isNodeError(error) &&
    (error.code === "ENOENT" ||
      error.code === "EACCES" ||
      error.code === "EPERM")
  );
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
