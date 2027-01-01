import { useState } from 'react';
import type { BotLogin, BotSnapshot, BotHomeHarness } from '@droidex/protocol';
import {
  providerDefaultModel,
  providerModelCatalog,
} from '../../../features/providers/providerIdentity';
import { shallowEqual, useStoreSelector } from '../../../hooks/useStore';
import {
  firstToThink,
  harnessOf,
  homeOf,
  loginKey,
  signedIn,
  whyNotThinking,
  type Home,
  type HomeSettings,
} from '../accounts';

/**
 * What the bot will run on: your pick while it is available, else what it runs on now,
 * else the first that can. Null when none can.
 */
export function useHomeDraft({ customize, home }: BotSnapshot): {
  home: Home | null;
  onAgent: (agent: BotHomeHarness) => void;
  onHome: (next: HomeSettings) => void;
} {
  const [picked, setPicked] = useState<HomeSettings | null>(null);
  const { droidModels, statuses } = useStoreSelector(
    (state) => ({ droidModels: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  // The agent's own default, which the bot's list of models does not mark.
  const usual = (login: BotLogin): HomeSettings => {
    const { provider } = login;
    const catalog = providerModelCatalog(provider, droidModels, statuses);
    const modelId = providerDefaultModel(provider, catalog, statuses)?.id;
    const offered = harnessOf(customize, provider)?.models ?? [];
    return { login, modelId: offered.find(({ id }) => id === modelId)?.id ?? offered.at(0)?.id };
  };

  const canUse = (settings: HomeSettings) =>
    signedIn(customize, settings.login.provider).some(
      (login) => loginKey(login) === loginKey(settings.login),
    );
  const first = firstToThink(customize);
  const settings =
    [picked, home.settings].find((one) => one && canUse(one)) ?? (first && usual(first));

  return {
    home: settings ? homeOf(customize, settings) : null,
    onAgent: (agent) => {
      if (whyNotThinking(customize, agent)) return;
      const login = signedIn(customize, agent).at(0);
      if (login) setPicked(usual(login));
    },
    onHome: setPicked,
  };
}
