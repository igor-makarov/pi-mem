import {
  replaceMemoryEntry,
  type MemoryKind,
  writeMemoryEntry,
} from "../memory.ts";
import { fail, print, resolveCliMemoryDir, runCli } from "./shared.ts";

const USAGE =
  "Usage: memory-write <long-term|daily> [--replace <entry-id-or-file>] <content>";

await runCli(async () => {
  const args = process.argv.slice(2);
  const target = args.shift();
  if (!target) fail(USAGE);

  let replace: string | undefined;
  if (args[0] === "--replace") {
    args.shift();
    replace = args.shift();
    if (!replace) fail("Error: --replace requires an entry filename");
  } else if (args[0]?.startsWith("--replace=")) {
    replace = args.shift()?.slice("--replace=".length);
    if (!replace) fail("Error: --replace requires an entry filename");
  }

  const content = args.join(" ").trim();
  if (!content) fail("Error: content is required");

  let kind: MemoryKind;
  switch (target) {
    case "daily":
    case "long-term":
      kind = target;
      break;
    default:
      fail("Error: target must be 'long-term' or 'daily'");
  }

  const root = await resolveCliMemoryDir();
  const entry = replace
    ? await replaceMemoryEntry(root, kind, replace, content)
    : await writeMemoryEntry(root, kind, content);

  print(
    `${replace ? "Replaced" : "Wrote"} ${kind} memory entry: ${entry.path}`,
  );
});
