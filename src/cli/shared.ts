import { resolveMemoryDir } from "../memory.ts";

export async function resolveCliMemoryDir(): Promise<string> {
  return resolveMemoryDir(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
}

export function print(text: string): void {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

export function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

export async function runCli(main: () => Promise<void>): Promise<void> {
  try {
    await main();
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}
