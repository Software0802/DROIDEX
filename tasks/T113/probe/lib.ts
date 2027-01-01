// Shared by the probes. Everything is synthetic and local: a fake Anthropic API and a fake
// Project MCP server on loopback, and the real Claude Code CLI kept in a sandbox with its own
// home, no network, no keychain and no access to the user's files.
import { createHash, randomFillSync } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

export const ROOT = process.env.ROOT!; // checkout of DROIDEX under test
export const WORK = process.env.WORK!; // scratch folder of this run
export const API_PORT = Number(process.env.API_PORT ?? 4160);
export const MCP_PORT = Number(process.env.MCP_PORT ?? 4161);
const CLI = process.env.CLI!; // real claude binary

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

// ── synthetic pictures: a solid colour PNG per name, stored like chat-attachments does ──
function crc32(buf: Buffer) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body));
  return Buffer.concat([head, body, tail]);
}
function encode(width: number, height: number, pixels: (row: Buffer) => void): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const rows = Array.from({ length: height }, () => {
    const row = Buffer.alloc(1 + width * 3);
    pixels(row.subarray(1));
    return row;
  });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 1 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
export const png = (seed: number) =>
  encode(64, 64, (row) =>
    row.forEach((_, i) => (row[i] = [seed, 255 - seed, (seed * 7) % 256][i % 3]!)),
  );
/** The same 64x64 picture, made exactly `bytes` long by a chunk that viewers skip. */
export function padded(bytes: number): Buffer {
  const plain = png(90);
  const end = plain.length - 12;
  return Buffer.concat([
    plain.subarray(0, end),
    chunk('prVt', Buffer.alloc(bytes - plain.length - 12, 7)),
    plain.subarray(end),
  ]);
}
export const noise = (width: number, height: number) =>
  encode(width, height, (row) => void randomFillSync(row));
let seed = 10;
/** A new picture in a store shaped like the app's, with or without a space in its folder. */
export function picture(spaced = true): string {
  const bytes = png((seed += 3));
  const dir = join(
    WORK,
    spaced ? 'App Support/DROIDEX Test' : 'AppSupport',
    'chat-attachments/objects',
  );
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${sha(bytes)}.png`);
  writeFileSync(path, bytes);
  return path;
}

// ── fake Anthropic API ──
export interface Seen {
  n: number;
  messages: { role: string; content: any }[];
  tools: string[];
  system: string;
}
export const seen: Seen[] = [];
/** Answers still to give, first in first out: a tool call, or words. Words when empty. */
export const script: (({ tool: string; input?: unknown } | { text: string }) & {
  hold?: Promise<void>;
})[] = [];

const read = async (req: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts).toString('utf8');
};
function sse(res: ServerResponse, model: string, answer: (typeof script)[number]) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_fake' });
  const send = (type: string, data: object) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const usage = {
    input_tokens: 10,
    output_tokens: 5,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
  };
  send('message_start', {
    message: {
      id: `msg_${Math.random().toString(36).slice(2)}`,
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage,
    },
  });
  if ('tool' in answer) {
    send('content_block_start', {
      index: 0,
      content_block: {
        type: 'tool_use',
        id: `toolu_${Math.random().toString(36).slice(2)}`,
        name: answer.tool,
        input: {},
      },
    });
    send('content_block_delta', {
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(answer.input ?? {}) },
    });
  } else {
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: answer.text } });
  }
  send('content_block_stop', { index: 0 });
  send('message_delta', {
    delta: { stop_reason: 'tool' in answer ? 'tool_use' : 'end_turn', stop_sequence: null },
    usage: { output_tokens: 5 },
  });
  send('message_stop', {});
  res.end();
}
export const api = createServer(async (req, res) => {
  const body = await read(req);
  if (!req.url?.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ input_tokens: 10 }));
    return;
  }
  const request = JSON.parse(body);
  const system =
    (Array.isArray(request.system)
      ? request.system.map((s: any) => s.text).join('\n')
      : request.system) ?? '';
  const tools = (request.tools ?? []).map((t: any) => t.name);
  // Titles, summaries of tool use and the like run beside the chat; only its own turns count.
  const own =
    tools.some((t: string) => t.startsWith('mcp__droidex-project__')) || tools.includes('Read');
  if (own) {
    seen.push({ n: seen.length + 1, messages: request.messages, tools, system });
  }
  const answer = (own && script.shift()) || { text: own ? 'ok' : '{"title":"probe"}' };
  if ('hold' in answer) await answer.hold;
  sse(res, request.model, answer);
});

// ── fake Project tools: `wait` keeps the turn busy until the probe lets go ──
let release: () => void = () => undefined;
let called: () => void = () => undefined;
export let toolCalled = new Promise<void>((r) => (called = r));
export const letGo = () => {
  release();
  toolCalled = new Promise<void>((r) => (called = r));
};
export const mcp = createServer(async (req, res) => {
  const body = await read(req);
  if (req.method !== 'POST') return void res.writeHead(405).end();
  const message = JSON.parse(body);
  const reply = (result: unknown) =>
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  if (message.id === undefined) return void res.writeHead(202).end();
  if (message.method === 'initialize')
    return void reply({
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'droidex-project', version: '1' },
    });
  if (message.method === 'tools/list')
    return void reply({
      tools: [
        { name: 'wait', description: 'Waits.', inputSchema: { type: 'object', properties: {} } },
      ],
    });
  if (message.method === 'tools/call') {
    const gone = new Promise<void>((r) => (release = r));
    called();
    await gone;
    return void reply({ content: [{ type: 'text', text: 'done' }] });
  }
  reply({});
});
export const WAIT = 'mcp__droidex-project__wait';
export const listen = () =>
  Promise.all([
    new Promise<void>((r) => api.listen(API_PORT, '127.0.0.1', () => r())),
    new Promise<void>((r) => mcp.listen(MCP_PORT, '127.0.0.1', () => r())),
  ]);

// ── the real CLI, kept away from everything of the user's ──
/** `inside` leaves the sandbox out, for a caller that already runs in it: it cannot be nested. */
export function sandboxedCli(inside = false): string {
  const home = join(WORK, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  const user = realpathSync('/Users/' + process.env.USER);
  const profile = join(WORK, 'deny.sb');
  writeFileSync(
    profile,
    `(version 1)(allow default)
(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(allow network-outbound (remote unix-socket))
(deny process-exec (literal "/usr/bin/security"))
(deny mach-lookup (global-name "com.apple.SecurityServer")(global-name "com.apple.securityd.xpc")(global-name "com.apple.securityd"))
(deny file-read* (subpath "${user}/.claude")(subpath "${user}/Library/Application Support")(subpath "${user}/Library/Keychains"))
(deny file-write* (subpath "${user}"))
`,
  );
  const path = join(WORK, 'claude-sandboxed');
  writeFileSync(
    path,
    `#!/bin/sh
printf '%s\\n' "$*" >> "${WORK}/argv.log"
export HOME="${home}" CLAUDE_CONFIG_DIR="${home}/.claude" ANTHROPIC_BASE_URL="http://127.0.0.1:${API_PORT}" ANTHROPIC_API_KEY=sk-ant-fake
export DISABLE_TELEMETRY=1 DISABLE_ERROR_REPORTING=1 DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
unset ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN CLAUDECODE CLAUDE_CODE_ENTRYPOINT
tee -a "${WORK}/stdin.jsonl" | exec ${inside ? '' : `/usr/bin/sandbox-exec -f "${profile}" `}"${CLI}" "$@"
`,
  );
  chmodSync(path, 0o755);
  return path;
}

// ── reading what the model was given ──
const flat = (content: any): any[] =>
  typeof content === 'string'
    ? [{ type: 'text', text: content }]
    : content.flatMap((b: any) =>
        b.type === 'tool_result' && Array.isArray(b.content)
          ? [{ type: 'text', text: '[tool_result]' }, ...b.content]
          : [b],
      );
/** Where a picture's bytes and its path stand in a request, by message and block. */
export function delivered(request: Seen, path: string) {
  const name = path.split('/').pop()!.replace('.png', '');
  const images: string[] = [];
  const paths: string[] = [];
  request.messages.forEach((m, i) =>
    flat(m.content).forEach((b, j) => {
      if (b.type === 'image' && sha(Buffer.from(b.source.data, 'base64')) === name)
        images.push(`${i}.${j}`);
      if (b.type === 'text' && b.text.includes(name)) paths.push(`${i}.${j}`);
    }),
  );
  return { images, paths };
}
/** Each picture in a request: its type, pixels when it is a PNG, and kilobytes. */
export function imageSizes(request: Seen): string[] {
  return request.messages
    .flatMap((m) => flat(m.content))
    .filter((b) => b.type === 'image')
    .map((b) => {
      const bytes = Buffer.from(b.source.data, 'base64');
      const px =
        b.source.media_type === 'image/png'
          ? ` ${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`
          : '';
      return `${b.source.media_type}${px} ${Math.round(bytes.length / 1024)}KB`;
    });
}
export function outline(request: Seen): string[] {
  return request.messages.flatMap((m, i) =>
    flat(m.content).map(
      (b, j) =>
        `  ${i}.${j} ${m.role} ${b.type} ${b.type === 'text' ? JSON.stringify(b.text.replaceAll(WORK, '$WORK').replace(/[0-9a-f]{56}\.png/g, '….png')).slice(0, 420) : b.type === 'image' ? `${b.source.media_type} ${sha(Buffer.from(b.source.data, 'base64')).slice(0, 8)}` : (b.name ?? '')}`,
    ),
  );
}
