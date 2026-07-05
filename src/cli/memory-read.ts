import {
  formatDate,
  listMemoryEntries,
  readDailyMemory,
  readLongTermMemory,
} from "../memory.ts";
import { fail, print, resolveCliMemoryDir, runCli } from "./shared.ts";

const USAGE = "Usage: memory-read <long-term|daily|list> [date]";

await runCli(async () => {
  const [target, date = formatDate()] = process.argv.slice(2);
  if (!target) fail(USAGE);

  const root = await resolveCliMemoryDir();

  switch (target) {
    case "long-term":
      print(await readLongTermMemory(root));
      return;
    case "daily":
      print(await readDailyMemory(root, date));
      return;
    case "list":
      print(await listMemoryEntries(root));
      return;
    default:
      fail("Error: target must be 'long-term', 'daily', or 'list'");
  }
});
