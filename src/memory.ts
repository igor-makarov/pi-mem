import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

export type MemoryKind = "long-term" | "daily";

export interface MemoryPaths {
  root: string;
  longTermFile: string;
  longTermDir: string;
  dailyDir: string;
}

export interface MemoryEntry {
  kind: MemoryKind;
  fileName: string;
  path: string;
  content: string;
}

export interface MemoryEntryReference {
  target: MemoryKind;
  timestamp: string;
  path?: string;
  contentHash?: string;
}

export interface BuiltMemoryContext {
  content: string;
  entries: MemoryEntryReference[];
}

export interface BuildMemoryContextIncrementalOptions {
  exclude: Iterable<MemoryEntryReference>;
}

export interface BuildMemoryContextOptions {
  incrementalOptions?: BuildMemoryContextIncrementalOptions;
}

interface LongTermMemoryEntryRegion {
  label: string;
  fileName: string;
  contentStart: number;
  end: number;
  content: string;
}

interface DailyMemoryContextSection {
  date: string;
  label: string;
  content: string;
}

const ENTRY_EXTENSION = ".md";
const LONG_TERM_MEMORY_FILE_NAME = "MEMORY.md";
const ENTRY_FILE_PATTERN =
  /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}(?:-\d+)?\.md$/u;
const ENTRY_LABEL_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:-\d+)?$/u;
const LONG_TERM_ENTRY_MARKER_PATTERN =
  /^<!--\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:-\d+)?)\s*-->\r?\n?/gmu;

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
  const envDir = process.env.PI_MEM_DIR;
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

  if (!configuredDir) return join(projectDir, "pi-mem");
  return resolveConfiguredPath(configuredDir, projectDir);
}

export function getMemoryPaths(root: string): MemoryPaths {
  return {
    root,
    longTermFile: join(root, LONG_TERM_MEMORY_FILE_NAME),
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
  if (kind === "long-term") {
    return appendLongTermMemoryEntry(root, content);
  }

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
  if (kind === "long-term") {
    return replaceLongTermMemoryEntry(root, fileName, content);
  }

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
  if (kind === "long-term") return readLongTermMemoryEntries(root);
  return readDirectoryMemoryEntries(root, kind);
}

export async function readLongTermMemory(root: string): Promise<string> {
  const raw = await readOptionalFile(getMemoryPaths(root).longTermFile);
  if (raw !== undefined && raw.trim()) return raw.trimEnd();

  const entries = await readDirectoryMemoryEntries(root, "long-term");
  return entries.length === 0
    ? "No long-term memory entries."
    : formatEntries(entries);
}

export async function readDailyMemory(
  root: string,
  date = formatDate(),
): Promise<string> {
  const entries = await readDailyMemoryEntriesForDate(root, date);
  return formatDailyMemory(date, entries);
}

export async function listMemoryEntries(root: string): Promise<string> {
  const longTermEntries = await readMemoryEntries(root, "long-term");
  const dailyEntries = await readMemoryEntries(root, "daily");

  const longTermLines =
    longTermEntries.length === 0
      ? ["  (empty)"]
      : longTermEntries.map((entry) => `  ${entry.fileName}`);
  const dailyLines =
    dailyEntries.length === 0
      ? ["  (empty)"]
      : dailyEntries.map((entry) => `  ${entry.fileName}`);

  return [
    `long-term (${LONG_TERM_MEMORY_FILE_NAME}):\n${longTermLines.join("\n")}`,
    `daily:\n${dailyLines.join("\n")}`,
  ].join("\n\n");
}

export async function buildMemoryContext(
  packageRoot: string,
  cwd: string,
  options: BuildMemoryContextOptions = {},
): Promise<BuiltMemoryContext> {
  const root = await resolveMemoryDir(cwd);
  const incrementalOptions = options.incrementalOptions;
  const isIncremental = incrementalOptions !== undefined;
  const exclusion = createMemoryEntryExclusion(
    incrementalOptions?.exclude ?? [],
  );
  const longTermEntries = filterExcludedMemoryEntries(
    await readMemoryEntries(root, "long-term"),
    exclusion,
  );
  const dailyEntries = filterExcludedMemoryEntries(
    await readMemoryEntries(root, "daily"),
    exclusion,
  );
  const injectedEntries = [...longTermEntries, ...dailyEntries].map(
    memoryEntryReference,
  );

  if (injectedEntries.length === 0 && isIncremental) {
    return { content: "", entries: [] };
  }

  const includeEmptySections = !isIncremental;
  const sections: string[] = [];

  if (!isIncremental) {
    const cliPrompt = await readFile(
      join(packageRoot, "prompts", "CLI.md"),
      "utf8",
    );
    sections.push(cliPrompt.trimEnd(), "", "---", "");
  }

  if (longTermEntries.length > 0 || includeEmptySections) {
    sections.push(
      "## Long-term memory",
      "",
      longTermEntries.length === 0
        ? "No long-term memory entries."
        : formatEntries(longTermEntries),
      "",
    );
  }

  const dailySections = buildDailyMemoryContextSectionsFromEntries(
    dailyEntries,
    new Date(),
    includeEmptySections,
  );
  sections.push(
    ...dailySections.flatMap((section) => [
      `## Daily memory: ${section.date} (${section.label})`,
      "",
      section.content,
      "",
    ]),
  );

  return { content: sections.join("\n").trimEnd(), entries: injectedEntries };
}

function buildDailyMemoryContextSectionsFromEntries(
  entries: MemoryEntry[],
  now = new Date(),
  includeEmptyFallbacks = true,
): DailyMemoryContextSection[] {
  const entriesByDate = groupDailyEntriesByDate(entries);
  const today = formatDate(now);
  const selectedDates = [...entriesByDate.keys()]
    .filter((date) => date <= today)
    .sort()
    .reverse()
    .slice(0, 2);

  if (includeEmptyFallbacks && selectedDates.length === 0) {
    selectedDates.push(formatDate(addDays(now, -1)));
  }

  if (includeEmptyFallbacks && selectedDates.length === 1) {
    selectedDates.push(
      formatDate(addDays(parseLocalDate(selectedDates[0]), -1)),
    );
  }

  return selectedDates.map((date) => ({
    date,
    label: relativeDateLabel(date, now),
    content: formatDailyMemory(date, entriesByDate.get(date) ?? []),
  }));
}

function groupDailyEntriesByDate(
  entries: MemoryEntry[],
): Map<string, MemoryEntry[]> {
  const entriesByDate = new Map<string, MemoryEntry[]>();

  for (const entry of entries) {
    const date = dailyEntryDateFromFileName(entry.fileName);
    if (!date) continue;

    const entriesForDate = entriesByDate.get(date) ?? [];
    entriesForDate.push(entry);
    entriesByDate.set(date, entriesForDate);
  }

  return entriesByDate;
}

function dailyEntryDateFromFileName(fileName: string): string | undefined {
  return /^(\d{4}-\d{2}-\d{2})(?:-|\.md$)/u.exec(fileName)?.[1];
}

function relativeDateLabel(date: string, now: Date): string {
  const today = parseLocalDate(formatDate(now));
  const target = parseLocalDate(date);
  const daysAgo = Math.round(
    (today.getTime() - target.getTime()) / (24 * 60 * 60 * 1000),
  );

  switch (daysAgo) {
    case 0:
      return "today";
    case 1:
      return "yesterday";
    case 2:
      return "day before yesterday";
    default:
      return daysAgo > 0 ? `${daysAgo} days ago` : `${-daysAgo} days from now`;
  }
}

function parseLocalDate(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day);
}

async function readDailyMemoryEntriesForDate(
  root: string,
  date: string,
): Promise<MemoryEntry[]> {
  const legacyFileName = `${date}${ENTRY_EXTENSION}`;
  return (await readMemoryEntries(root, "daily")).filter(
    (entry) =>
      entry.fileName === legacyFileName ||
      entry.fileName.startsWith(`${date}-`),
  );
}

function formatDailyMemory(date: string, entries: MemoryEntry[]): string {
  return entries.length === 0
    ? `No daily entries for ${date}.`
    : formatEntries(entries);
}

async function appendLongTermMemoryEntry(
  root: string,
  content: string,
): Promise<MemoryEntry> {
  const normalized = normalizeContent(content);
  const paths = getMemoryPaths(root);
  await mkdir(paths.root, { recursive: true });

  const raw = await readOptionalFile(paths.longTermFile);
  const existing = raw?.trim() ? raw : "";
  const label = reserveLongTermEntryLabel(existing);
  const separator = entrySeparatorForAppend(existing);
  const entry = `<!-- ${label} -->\n${normalized}`;

  await writeFile(
    paths.longTermFile,
    `${existing}${separator}${entry}`,
    "utf8",
  );

  return {
    kind: "long-term",
    fileName: entryFileNameFromTimestampLabel(label),
    path: paths.longTermFile,
    content: normalized,
  };
}

async function replaceLongTermMemoryEntry(
  root: string,
  entryId: string,
  content: string,
): Promise<MemoryEntry> {
  const normalized = normalizeContent(content);
  const label = normalizeLongTermEntryLabel(entryId);
  const paths = getMemoryPaths(root);
  const raw = await readOptionalFile(paths.longTermFile);

  if (raw === undefined) {
    throw new Error(
      `No long-term memory file found at ${paths.longTermFile}; cannot replace ${entryId}`,
    );
  }

  const matches = parseLongTermMemoryFile(raw).filter(
    (entry) => entry.label === label,
  );
  if (matches.length === 0) {
    throw new Error(`No long-term memory entry named ${entryId}`);
  }
  if (matches.length > 1) {
    throw new Error(`Multiple long-term memory entries named ${entryId}`);
  }

  const [match] = matches;
  const after = raw.slice(match.end);
  const separator = after.length > 0 ? "\n" : "";
  const updated = `${raw.slice(0, match.contentStart)}${normalized}${separator}${after}`;

  await writeFile(paths.longTermFile, updated, "utf8");

  return {
    kind: "long-term",
    fileName: entryFileNameFromTimestampLabel(label),
    path: paths.longTermFile,
    content: normalized,
  };
}

async function readLongTermMemoryEntries(root: string): Promise<MemoryEntry[]> {
  const paths = getMemoryPaths(root);
  const raw = await readOptionalFile(paths.longTermFile);

  if (raw !== undefined) {
    const entries = parseLongTermMemoryFile(raw);
    if (entries.length > 0) {
      return entries.map((entry) => ({
        kind: "long-term" as const,
        fileName: entry.fileName,
        path: paths.longTermFile,
        content: normalizeContentForRead(entry.content),
      }));
    }

    return raw.trim()
      ? [
          {
            kind: "long-term",
            fileName: LONG_TERM_MEMORY_FILE_NAME,
            path: paths.longTermFile,
            content: normalizeContentForRead(raw),
          },
        ]
      : [];
  }

  return readDirectoryMemoryEntries(root, "long-term");
}

async function readDirectoryMemoryEntries(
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

function reserveLongTermEntryLabel(raw: string): string {
  const base = timestampLabelFromFileName(`${formatEntryTimestamp()}.md`);
  const existingLabels = new Set(
    parseLongTermMemoryFile(raw).map((entry) => entry.label),
  );

  for (let suffix = 0; suffix < 10_000; suffix += 1) {
    const label = suffix === 0 ? base : `${base}-${suffix}`;
    if (!existingLabels.has(label)) return label;
  }

  throw new Error("Unable to reserve long-term memory entry label");
}

function parseLongTermMemoryFile(raw: string): LongTermMemoryEntryRegion[] {
  const matches = [...raw.matchAll(LONG_TERM_ENTRY_MARKER_PATTERN)];

  return matches.map((match, index) => {
    const label = match[1];
    const contentStart = (match.index ?? 0) + match[0].length;
    const end = matches[index + 1]?.index ?? raw.length;

    return {
      label,
      fileName: entryFileNameFromTimestampLabel(label),
      contentStart,
      end,
      content: raw.slice(contentStart, end),
    };
  });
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

export function memoryEntryReference(entry: MemoryEntry): MemoryEntryReference {
  return {
    target: entry.kind,
    timestamp: timestampLabelFromFileName(entry.fileName),
    path: entry.path,
    contentHash: hashMemoryContent(entry.content),
  };
}

export function hashMemoryContent(content: string): string {
  return createHash("sha256").update(content.trimEnd()).digest("hex");
}

function filterExcludedMemoryEntries(
  entries: MemoryEntry[],
  exclusion: MemoryEntryExclusion,
): MemoryEntry[] {
  return entries.filter((entry) => !isMemoryEntryExcluded(entry, exclusion));
}

interface MemoryEntryExclusion {
  exact: Set<string>;
  broad: Set<string>;
}

function createMemoryEntryExclusion(
  references: Iterable<MemoryEntryReference>,
): MemoryEntryExclusion {
  const exact = new Set<string>();
  const broad = new Set<string>();

  for (const reference of references) {
    if (reference.contentHash) {
      exact.add(memoryEntryReferenceExactKey(reference));
    } else {
      broad.add(memoryEntryReferenceBroadKey(reference));
    }
  }

  return { exact, broad };
}

function isMemoryEntryExcluded(
  entry: MemoryEntry,
  exclusion: MemoryEntryExclusion,
): boolean {
  const reference = memoryEntryReference(entry);
  return (
    exclusion.exact.has(memoryEntryReferenceExactKey(reference)) ||
    exclusion.broad.has(memoryEntryReferenceBroadKey(reference))
  );
}

function memoryEntryReferenceExactKey(reference: MemoryEntryReference): string {
  return `${memoryEntryReferenceBroadKey(reference)}\0${reference.contentHash ?? ""}`;
}

function memoryEntryReferenceBroadKey(reference: MemoryEntryReference): string {
  return `${reference.target}\0${reference.timestamp}`;
}

export function formatMemoryEntryLocation(
  path: string,
  timestamp: string,
): string {
  return timestampLabelFromFileName(basename(path)) === timestamp
    ? path
    : `${path}: ${timestamp}`;
}

export function timestampLabelFromFileName(fileName: string): string {
  if (!ENTRY_FILE_PATTERN.test(fileName)) {
    return basename(fileName, ENTRY_EXTENSION);
  }

  const parts = fileName.slice(0, -ENTRY_EXTENSION.length).split("-");
  const [year, month, day, hour, minute, second] = parts;
  const suffix = parts.length > 6 ? `-${parts.slice(6).join("-")}` : "";
  return `${year}-${month}-${day} ${hour}:${minute}:${second}${suffix}`;
}

function entryFileNameFromTimestampLabel(label: string): string {
  if (!ENTRY_LABEL_PATTERN.test(label)) return `${label}${ENTRY_EXTENSION}`;

  const [date, time] = label.split(" ");
  return `${date}-${time.replaceAll(":", "-")}${ENTRY_EXTENSION}`;
}

function normalizeLongTermEntryLabel(entryId: string): string {
  const trimmed = entryId.trim();
  if (!trimmed) throw new Error("replace entry id is required");
  if (trimmed !== basename(trimmed) || trimmed.includes("\\")) {
    throw new Error("replace must be a memory entry id, not a path");
  }

  if (ENTRY_LABEL_PATTERN.test(trimmed)) return trimmed;
  const normalizedFileName = normalizeEntryFileName(trimmed);
  return timestampLabelFromFileName(normalizedFileName);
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

function normalizeContentForRead(content: string): string {
  const trimmed = content.trimEnd();
  return trimmed ? `${trimmed}\n` : "";
}

function entrySeparatorForAppend(existing: string): string {
  if (!existing) return "";
  if (existing.endsWith("\n\n")) return "";
  if (existing.endsWith("\n")) return "\n";
  return "\n\n";
}

async function readOptionalFile(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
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
