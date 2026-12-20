import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { filterRecords } from '../src/adapters/index.js';
import { generateDemoRecords } from '../src/demo.js';
import { ErrorCode, LATEST_PROTOCOL_VERSION, TOOLS, cachedLoader, handleLine, serveStdio, type McpDeps } from '../src/mcp.js';
import { isRecord } from '../src/util/guards.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'dist', 'index.js');
const FIXTURE_HOME = join(ROOT, 'tests', 'fixtures', 'home');
const NOW = new Date('2026-12-20T12:00:00.000Z');
const SECRETS = ['SECRET_PROMPT_DO_NOT_PRINT', 'SECRET_CODE_DO_NOT_PRINT'];

function deps(logs: string[] = []): McpDeps {
  const all = generateDemoRecords(NOW);
  return { load: async (since) => filterRecords(all, { since }), now: () => NOW, version: '9.9.9', log: (m) => logs.push(m), demo: true };
}

const req = (id: number, method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });

async function call(line: string, d: McpDeps = deps()): Promise<Record<string, unknown>> {
  const out = await handleLine(line, d);
  if (out === null) throw new Error('expected a response');
  const parsed: unknown = JSON.parse(out);
  if (!isRecord(parsed)) throw new Error('response is not an object');
  return parsed;
}

function resultOf(res: Record<string, unknown>): Record<string, unknown> {
  const r = res['result'];
  if (!isRecord(r)) throw new Error(`no result: ${JSON.stringify(res)}`);
  return r;
}

describe('MCP JSON-RPC handling', () => {
  it('initialize negotiates the protocol version and advertises tools', async () => {
    const res = await call(req(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } }));
    expect(res).toMatchObject({ jsonrpc: '2.0', id: 1 });
    expect(resultOf(res)).toMatchObject({ protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'tokentap', version: '9.9.9' } });
    const unknown = await call(req(2, 'initialize', { protocolVersion: '1999-01-01' }));
    expect(resultOf(unknown)['protocolVersion']).toBe(LATEST_PROTOCOL_VERSION);
  });

  it('notifications get no response; ping returns {}', async () => {
    expect(await handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), deps())).toBeNull();
    expect(resultOf(await call(req(3, 'ping')))).toEqual({});
  });

  it('tools/list exposes exactly the four read-only tools', async () => {
    const tools = resultOf(await call(req(4, 'tools/list')))['tools'];
    expect(Array.isArray(tools)).toBe(true);
    const list = Array.isArray(tools) ? tools.filter(isRecord) : [];
    expect(list.map((t) => t['name'])).toEqual(['get_usage_summary', 'get_audit_report', 'get_top_projects', 'get_context_audit']);
    for (const t of list) {
      expect(t['inputSchema']).toMatchObject({ type: 'object' });
      expect(t['annotations']).toMatchObject({ readOnlyHint: true });
    }
    expect(TOOLS).toHaveLength(4);
  });

  it('get_context_audit returns the context report and rejects a missing cwd', async () => {
    const demo = resultOf(await call(req(20, 'tools/call', { name: 'get_context_audit', arguments: {} })));
    expect(demo['isError']).toBe(false);
    expect(demo['structuredContent']).toMatchObject({ tool: 'tokentap', kind: 'optimize', demo: true });
    const live: McpDeps = { ...deps(), demo: false, home: FIXTURE_HOME, cwd: FIXTURE_HOME };
    const bad = resultOf(await call(req(21, 'tools/call', { name: 'get_context_audit', arguments: { cwd: 'does-not-exist' } }), live));
    expect(bad['isError']).toBe(true);
    const badType = resultOf(await call(req(22, 'tools/call', { name: 'get_context_audit', arguments: { cwd: 42 } }), live));
    expect(badType['isError']).toBe(true);
  });

  it('get_usage_summary returns structured metadata', async () => {
    const r = resultOf(await call(req(5, 'tools/call', { name: 'get_usage_summary', arguments: { since: '7d', by: 'project' } })));
    expect(r['isError']).toBe(false);
    expect(r['structuredContent']).toMatchObject({ tool: 'tokentap', window: 'last 7d', by: 'project', demo: true });
    const content = r['content'];
    expect(Array.isArray(content) && isRecord(content[0]) && content[0]['type'] === 'text').toBe(true);
  });

  it('get_audit_report and get_top_projects work with defaults and limits', async () => {
    const audit = resultOf(await call(req(6, 'tools/call', { name: 'get_audit_report', arguments: {} })));
    expect(audit['structuredContent']).toMatchObject({ kind: 'audit', window: 'last 7d' });
    const top = resultOf(await call(req(7, 'tools/call', { name: 'get_top_projects', arguments: { since: 'all', limit: 2 } })));
    const sc = top['structuredContent'];
    expect(isRecord(sc) && Array.isArray(sc['projects']) ? sc['projects'].length : -1).toBe(2);
  });

  it('bad tool input is a tool error; unknown tools/methods are protocol errors', async () => {
    const bad = resultOf(await call(req(8, 'tools/call', { name: 'get_top_projects', arguments: { limit: 0 } })));
    expect(bad['isError']).toBe(true);
    const badSince = resultOf(await call(req(9, 'tools/call', { name: 'get_usage_summary', arguments: { since: 'forever' } })));
    expect(badSince['isError']).toBe(true);
    expect(await call(req(10, 'tools/call', { name: 'rm_rf' }))).toMatchObject({ error: { code: ErrorCode.InvalidParams } });
    expect(await call(req(11, 'resources/list'))).toMatchObject({ id: 11, error: { code: ErrorCode.MethodNotFound } });
    expect(await call('{not json')).toMatchObject({ id: null, error: { code: ErrorCode.ParseError } });
    expect(await call('{"id":1,"method":"ping"}')).toMatchObject({ error: { code: ErrorCode.InvalidRequest } });
    expect(await call('[]')).toMatchObject({ error: { code: ErrorCode.InvalidRequest } });
  });

  it('internal failures are reported without leaking details', async () => {
    const logs: string[] = [];
    const d: McpDeps = { ...deps(logs), load: async () => Promise.reject(new Error('/home/someone/secret path')) };
    const res = await call(req(12, 'tools/call', { name: 'get_usage_summary' }), d);
    expect(res).toMatchObject({ error: { code: ErrorCode.InternalError, message: 'Internal error.' } });
    expect(logs.join('\n')).toContain('failed');
  });

  it('cachedLoader reuses scans within the TTL', async () => {
    let calls = 0;
    let clock = 0;
    const load = cachedLoader(async () => {
      calls++;
      return [];
    }, 1_000, () => clock);
    await load(undefined);
    await load(undefined);
    expect(calls).toBe(1);
    clock = 5_000;
    await load(undefined);
    expect(calls).toBe(2);
  });

  it('serveStdio answers in order and writes only JSON lines', async () => {
    const input = new PassThrough();
    const lines: string[] = [];
    const done = serveStdio(input, (l) => lines.push(l), deps());
    input.write(req(1, 'initialize', {}) + '\n');
    input.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n\n');
    input.write(req(2, 'tools/list') + '\n');
    input.end();
    await done;
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => (JSON.parse(l) as { id: number }).id)).toEqual([1, 2]);
  });
});

describe('tokentap mcp (subprocess over stdio)', () => {
  beforeAll(() => {
    if (!existsSync(CLI)) {
      const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
      const res = spawnSync(process.execPath, [tsc, '-p', join(ROOT, 'tsconfig.build.json')], { encoding: 'utf8' });
      if (res.status !== 0) throw new Error(`build failed: ${res.stdout}${res.stderr}`);
    }
  });

  it('handles initialize, tools/list and tools/call against real fixture logs', async () => {
    const child = spawn(process.execPath, [CLI, 'mcp'], {
      cwd: FIXTURE_HOME,
      env: { PATH: process.env.PATH ?? '', HOME: FIXTURE_HOME, USERPROFILE: FIXTURE_HOME },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    child.stderr.setEncoding('utf8').on('data', (c: string) => (stderr += c));
    const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));

    child.stdin.write(req(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'vitest', version: '0' } }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    child.stdin.write(req(2, 'tools/list') + '\n');
    child.stdin.write(req(3, 'tools/call', { name: 'get_usage_summary', arguments: { since: 'all' } }) + '\n');
    child.stdin.write(req(4, 'tools/call', { name: 'get_top_projects', arguments: { since: 'all', limit: 3 } }) + '\n');
    child.stdin.write(req(5, 'tools/call', { name: 'get_audit_report', arguments: { since: 'all' } }) + '\n');
    child.stdin.write(req(6, 'tools/call', { name: 'get_context_audit', arguments: {} }) + '\n');
    child.stdin.end();
    expect(await exited).toBe(0);

    const responses = stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { id: number; result?: { protocolVersion?: string; tools?: unknown[]; isError?: boolean; structuredContent?: { summary?: { activeAgents?: string[] } } } });
    expect(responses.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(responses[0]?.result?.protocolVersion).toBe('2025-06-18');
    expect(responses[1]?.result?.tools).toHaveLength(4);
    expect(responses[5]?.result?.isError).toBe(false);
    expect(responses[2]?.result?.isError).toBe(false);
    expect(responses[2]?.result?.structuredContent?.summary?.activeAgents).toContain('claude-code');
    for (const s of SECRETS) expect(stdout + stderr).not.toContain(s);
    expect(stdout).not.toContain(FIXTURE_HOME);
    expect(stderr).toContain('ready on stdio');
  });
});
