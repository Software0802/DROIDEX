import type { ProviderStatus } from '@droidex/protocol';
import { latestModelPrice } from '../usage/UsagePricing.js';

type Cost = 'free' | 'low' | 'medium' | 'high' | 'unknown';

export function classifyModelCost(
  model: string,
  freeModel = false,
): {
  cost: Cost;
  inputMicrousdPerMtok: number | null;
  outputMicrousdPerMtok: number | null;
} {
  const price = freeModel
    ? { inputMicrousdPerMtok: 0, outputMicrousdPerMtok: 0 }
    : latestModelPrice(model.replace(/\[[^\]]*\]$/u, '').replace(/^[^/]+\//u, ''));
  const inputMicrousdPerMtok = price?.inputMicrousdPerMtok ?? null;
  let cost: Cost;
  if (inputMicrousdPerMtok === null) cost = 'unknown';
  else if (inputMicrousdPerMtok === 0) cost = 'free';
  else if (inputMicrousdPerMtok <= 1_000_000) cost = 'low';
  else if (inputMicrousdPerMtok <= 3_000_000) cost = 'medium';
  else cost = 'high';
  return {
    cost,
    inputMicrousdPerMtok,
    outputMicrousdPerMtok: price?.outputMicrousdPerMtok ?? null,
  };
}

function modelRank({ id, costTier }: ProviderStatus['models'][number]) {
  const tier = costTier?.trim().toLowerCase();
  if (tier === 'free' || tier === 'included') return 0;
  if (tier === 'low') return 1;
  if (tier === 'medium') return 2;
  if (tier === 'high' || tier === 'priority') return 3;
  const { cost } = classifyModelCost(id);
  if (cost !== 'unknown') return ['free', 'low', 'medium', 'high'].indexOf(cost);
  if (/haiku|mini|nano|flash/i.test(id)) return 1;
  if (/opus|priority/i.test(id)) return 3;
  return 2;
}

/** A harness's default model, or its lowest-cost one for a lead the user picked no model for. */
export function modelChoice(
  status?: Pick<ProviderStatus, 'models' | 'defaultModelId'>,
  cheapest = false,
) {
  let model =
    status?.models.find(({ id }) => id === status.defaultModelId) ??
    status?.models.find(({ isDefault }) => isDefault) ??
    status?.models.at(0);
  if (cheapest && status && model) {
    let bestTier = Infinity;
    let bestInput = Infinity;
    let bestOutput = Infinity;
    for (const candidate of status.models) {
      const tier = modelRank(candidate);
      if (tier > bestTier) continue;
      const price = classifyModelCost(candidate.id);
      const input = price.inputMicrousdPerMtok ?? Infinity;
      const output = price.outputMicrousdPerMtok ?? Infinity;
      if (tier === bestTier && (input > bestInput || (input === bestInput && output >= bestOutput)))
        continue;
      model = candidate;
      bestTier = tier;
      bestInput = input;
      bestOutput = output;
    }
  }
  return {
    defaultModel: model?.id ?? status?.defaultModelId,
    freeModel: !!model && modelRank(model) === 0,
  };
}
