import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Recursively list files under `dir` whose names end with one of `exts`.
 * Missing/unreadable directories yield an empty list. Symlinks are not followed.
 */
export async function walk(dir: string, exts: readonly string[], maxDepth = 8): Promise<string[]> {
  const out: string[] = [];
  async function visit(current: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(full, depth + 1);
      } else if (entry.isFile() && exts.some((e) => entry.name.endsWith(e))) {
        out.push(full);
      }
    }
  }
  await visit(dir, 0);
  return out.sort();
}

/** Stream lines of a text file. Yields nothing if the file cannot be read. */
export async function* readLines(file: string): AsyncGenerator<string> {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) yield line;
  } catch {
    return;
  } finally {
    rl.close();
    stream.destroy();
  }
}

/**
 * Stream parsed JSONL objects. Blank lines are ignored; malformed lines are
 * reported through `onError` and skipped — never thrown.
 */
export async function* readJsonl(
  file: string,
  onError?: (lineNo: number) => void,
): AsyncGenerator<unknown> {
  let lineNo = 0;
  for await (const line of readLines(file)) {
    lineNo++;
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      onError?.(lineNo);
      continue;
    }
    yield parsed;
  }
}
