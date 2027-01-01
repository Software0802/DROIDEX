import { readFileSync } from 'node:fs';
import {
  MEMORY_BUDGET,
  PROJECT_MEMORY_LAYERS,
  PROJECT_MEMORY_LAYER_KEYS,
  memoryBytes,
} from '../packages/protocol/src/memoryBudget.ts';

const requiredBytes = ['global', 'projectLibrary'];

function usageFrom(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Supply a JSON object from Project Context or the canonical memory text.');

  if (input.memoryBudget) {
    const usage = input.memoryBudget;
    const number = (n) => Number.isSafeInteger(n) && n >= 0;
    if (!requiredBytes.every((key) => number(usage[key])) ||
        !PROJECT_MEMORY_LAYER_KEYS.every((key) => number(usage[key]?.bytes) && number(usage[key]?.entries)))
      throw new Error('The Project Context response lacks a complete memory measurement.');
    return usage;
  }

  const parts = [...requiredBytes, ...PROJECT_MEMORY_LAYER_KEYS];
  for (const key of parts) {
    if (input[key] != null && typeof input[key] !== 'string')
      throw new Error(`${key} must be canonical text or null.`);
  }
  const usage = Object.fromEntries(requiredBytes.map((key) => [
    key, typeof input[key] === 'string' ? memoryBytes(input[key]) : null,
  ]));
  for (const key of PROJECT_MEMORY_LAYER_KEYS) {
    const text = input[key] ?? (key === 'rules' ? input.instructions : key === 'leadRules' ? input.lead : undefined);
    if (typeof text !== 'string') throw new Error(`Missing canonical ${key} text.`);
    usage[key] = { bytes: memoryBytes(text), entries: text.split(/\r\n?|\n/).filter((line) => line.startsWith('- ')).length };
  }
  return usage;
}

function run(input) {
  const usage = usageFrom(input.context ?? input);
  let exceeded = false;
  let project = usage.projectLibrary ?? 0;
  for (const key of PROJECT_MEMORY_LAYER_KEYS) {
    const limit = PROJECT_MEMORY_LAYERS[key];
    const layer = usage[key];
    project += layer.bytes;
    console.log(`${limit.label} ${layer.bytes} / ${limit.bytes} B · ${layer.entries} / ${limit.entries} entries`);
    exceeded ||= layer.bytes > limit.bytes || layer.entries > limit.entries;
  }
  const usageLine = (label, bytes, limit) =>
    console.log(`${label} ${bytes ?? 'unknown'} / ${limit} B`);
  const total = usage.global === null || usage.projectLibrary === null ? null : usage.global + project;
  usageLine('Global', usage.global, MEMORY_BUDGET.global);
  usageLine('Project', usage.projectLibrary === null ? null : project, MEMORY_BUDGET.project);
  usageLine('Total', total, MEMORY_BUDGET.total);
  exceeded ||= project > MEMORY_BUDGET.project || usage.global > MEMORY_BUDGET.global || total > MEMORY_BUDGET.total;
  if (input.external !== undefined) {
    if (!Array.isArray(input.external)) throw new Error('External sources must be an array.');
    for (const entry of input.external) {
      if (typeof entry?.label !== 'string' || typeof entry?.text !== 'string')
        throw new Error('An external source needs a label and text.');
      console.log(`External · ${entry.label} ${memoryBytes(entry.text)} B`);
    }
  }
  return exceeded ? 1 : total === null ? 2 : 0;
}

try {
  process.exitCode = run(JSON.parse(readFileSync(0, 'utf8')));
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
