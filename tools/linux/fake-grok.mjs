#!/usr/bin/env node
// The second offline CLI in the allowance walk. It can only report through
// the Project server given to its worker, over the app's loopback connection.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';

const home = homedir();
const scenarioFile = join(home, 'walk-allowance.json');
const [command, mode, transport] = process.argv.slice(2);
if (command === '--prepare') {
  writeFileSync(scenarioFile, JSON.stringify({
    task: 'Preserve the allowance draft',
    file: 'allowance-draft.txt',
    draft: 'Uncommitted work from Codex.\n',
    handoff: 'The draft is ready in the checkout and still uncommitted.',
    resetsAt: Math.floor(Date.now() / 1000) + 7200,
  }));
  process.exit(0);
}
if (command === '--version') {
  console.log('grok 1.0.45');
  process.exit(0);
}

const scenario = JSON.parse(readFileSync(scenarioFile, 'utf8'));
const log = (entry) => appendFileSync(join(home, 'walk-grok.jsonl'), `${JSON.stringify(entry)}\n`);
if (command === 'usage' && mode === '--json') {
  const usedPercent = 70;
  log({ allowance: usedPercent });
  console.log(JSON.stringify({
    status: 'ok',
    usedPercent,
    period: 'five_hour',
    resetsAt: new Date(scenario.resetsAt * 1000).toISOString(),
  }));
  process.exit(0);
}
const direct = mode === 'stdio';
const privateWorker = mode === '--no-leader' && transport === 'stdio';
if (command !== 'agent' || (!direct && !privateWorker))
  throw new Error('Expected a synthetic Grok stdio command.');

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const sessionId = `walk-grok-${process.pid}`;
const configOptions = [{
  type: 'select',
  id: 'model',
  name: 'Model',
  category: 'model',
  currentValue: 'grok-4.7',
  options: [{ value: 'grok-4.7', name: 'Grok 4.7' }],
}];
let checkout;
let project;
let permission;

function update(body) {
  send({ method: 'session/update', params: { sessionId, update: body } });
}

async function takeOver(prompt) {
  const text = prompt.map((block) => block.text ?? '').join('\n');
  if (!project || !text.includes('You are continuing T1 from another agent.') ||
      !text.includes(scenario.handoff)) {
    throw new Error('The worker did not receive the existing handoff.');
  }
  const url = new URL(project.url);
  if (project.type !== 'http' || url.protocol !== 'http:' || url.hostname !== '127.0.0.1')
    throw new Error('Expected the loopback Project MCP server.');
  log({ prompted: sessionId, checkout });

  const message = 'I continued the uncommitted draft in the same checkout.';
  const input = { status: 'blocked', message, summary: message };
  const toolCall = {
    toolCallId: 'takeover-report',
    title: 'use_tool',
    kind: 'other',
    status: 'pending',
    rawInput: { tool_name: `${project.name}__report`, tool_input: input },
    _meta: { 'x.ai/tool': { name: 'use_tool' } },
  };
  update({ sessionUpdate: 'tool_call', ...toolCall });
  const outcome = await new Promise((answer) => {
    permission = answer;
    send({
      id: 'report-permission',
      method: 'session/request_permission',
      params: {
        sessionId,
        toolCall,
        options: [
          { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' },
        ],
      },
    });
  });
  if (outcome?.outcome !== 'selected' || outcome.optionId !== 'allow_once')
    throw new Error('The takeover report was not allowed.');

  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...Object.fromEntries(project.headers.map(({ name, value }) => [name, value])),
    },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'report', arguments: input },
    }),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Project report returned HTTP ${response.status}.`);
  const data = body.split('\n').find((line) => line.startsWith('data:'))?.slice(5) ?? body;
  const { result } = JSON.parse(data);
  const content = result?.content[0]?.text;
  const success = Boolean(content && !result.isError && JSON.parse(content).sent === true);
  log({ reported: sessionId, success, content });
  if (!success) throw new Error('The Project rejected the takeover report.');
  update({ sessionUpdate: 'tool_call_update', toolCallId: toolCall.toolCallId, status: 'completed' });
  return { stopReason: 'end_turn', usage: { totalTokens: 30, inputTokens: 20, outputTokens: 10 } };
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (!method && id === 'report-permission') {
    permission?.(result?.outcome);
    return;
  }
  if (id === undefined) return;
  switch (method) {
    case 'initialize':
      send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Synthetic Grok', version: '1.0.45' },
          authMethods: [],
          agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { close: {} } },
        },
      });
      break;
    case 'session/new':
      checkout = params.cwd;
      project = params.mcpServers.find(({ name }) => name.startsWith('droidex-project-'));
      if (project) log({ opened: sessionId, checkout });
      send({ id, result: { sessionId, configOptions } });
      break;
    case 'session/set_config_option':
      send({ id, result: { configOptions } });
      break;
    case 'session/close':
      send({ id, result: {} });
      break;
    case 'session/prompt':
      void takeOver(params.prompt).then(
        (reply) => send({ id, result: reply }),
        (error) => {
          log({ takeoverError: error.message });
          send({ id, error: { code: -32000, message: error.message } });
        },
      );
      break;
    default:
      send({ id, error: { code: -32601, message: `Unexpected fixture method ${method}` } });
  }
});
