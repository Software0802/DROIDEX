const { randomUUID } = require('node:crypto');

// Bound to one private parent/child channel. A disconnect invalidates every grant.
function createComputerAuthorityChannel(child, isCurrent) {
  const pending = new Map();
  const grants = new Map();
  const revisions = new Map();
  let closed = false;
  const key = (deviceId, appSessionId) => JSON.stringify([deviceId, appSessionId]);
  function invalidate(entry) {
    revisions.set(entry, (revisions.get(entry) ?? 0) + 1);
    grants.delete(entry);
  }
  function close() {
    closed = true;
    grants.clear();
    for (const waiter of pending.values())
      waiter.reject(new Error('Remote authority disconnected.'));
    pending.clear();
  }
  child.on('disconnect', close);
  child.on('exit', close);
  child.on('message', (message) => {
    if (message?.type !== 'computer.authority.result' || typeof message.id !== 'string') return;
    pending.get(message.id)?.resolve(message);
  });
  async function request(payload) {
    if (closed || !isCurrent() || !child.connected)
      throw new Error('Remote authority unavailable.');
    const id = randomUUID();
    let timer;
    try {
      const answer = await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timer = setTimeout(() => reject(new Error('Remote authority did not confirm.')), 5000);
        timer.unref?.();
        child.send({ ...payload, id }, (error) => {
          if (error) close();
        });
      });
      if (answer.error) throw new Error(answer.error);
      if (closed || !isCurrent()) throw new Error('Remote authority disconnected.');
      return answer;
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }
  return {
    async grant(deviceId, appSessionId) {
      const entry = key(deviceId, appSessionId);
      invalidate(entry);
      const revision = revisions.get(entry);
      const answer = await request({ type: 'computer.grant', deviceId, appSessionId });
      if (typeof answer.generation !== 'string') throw new Error('Invalid remote grant.');
      if (revisions.get(entry) !== revision) throw new Error('Remote grant was superseded.');
      grants.set(entry, answer.generation);
    },
    async revoke(deviceId, appSessionId) {
      invalidate(key(deviceId, appSessionId));
      await request({ type: 'computer.revoke', deviceId, appSessionId });
    },
    async revokeDevice(deviceId) {
      for (const entry of revisions.keys())
        if (JSON.parse(entry)[0] === deviceId) invalidate(entry);
      await request({ type: 'computer.revokeDevice', deviceId });
    },
    async revokeSession(appSessionId) {
      for (const entry of revisions.keys())
        if (JSON.parse(entry)[1] === appSessionId) invalidate(entry);
      await request({ type: 'computer.revokeSession', appSessionId });
    },
    async revokeAll() {
      for (const entry of revisions.keys()) invalidate(entry);
      await request({ type: 'computer.revokeAll' });
    },
    async resolve(deviceId, appSessionId, command, cwd) {
      const generation = grants.get(key(deviceId, appSessionId));
      if (!generation) throw new Error('Remote decision permission has not been granted.');
      const answer = await request({
        type: 'computer.resolve',
        deviceId,
        appSessionId,
        generation,
        cwd,
        command,
      });
      if (!['applied', 'unavailable', 'rejected'].includes(answer.outcome))
        throw new Error('Remote decision was not confirmed.');
      return answer.outcome;
    },
  };
}

module.exports = { createComputerAuthorityChannel };
