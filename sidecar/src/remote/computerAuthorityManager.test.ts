import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import test from 'node:test';
import { remoteInteraction } from './computerAuthority.js';
import { createSessionManagerTestContext } from '../testing/sessionManagerTestContext.js';
import { latestApprovalRequest, permissionInput } from '../testing/sessionInteractionsSupport.js';

test('the normal session manager rejects stale workspace and revoked authority before claiming a request', async () => {
  const h = createSessionManagerTestContext();
  try {
    await h.create({
      sessionPurpose: 'chat',
      clientRef: 'synthetic',
      title: 'Synthetic',
      goal: 'go',
      cwd: h.home,
      interactionMode: 'auto',
      autonomy: 'low',
    });
    await h.waitForIdle();
    const handler = h.provider.session('provider-1').handlers.permissionHandler;
    assert.ok(handler);
    const pending = Promise.resolve(handler(permissionInput('tool')));
    const request = latestApprovalRequest(h.events);
    const command = {
      type: 'approval.respond',
      appSessionId: request.appSessionId,
      requestId: request.requestId,
      outcome: 'proceed_once',
    } as const;
    const cwd = realpathSync(h.home);
    let outcome = '';
    const remote = (workspace: string, authorize: () => void) =>
      remoteInteraction(request.appSessionId, workspace, authorize, (result) => {
        outcome = result;
      });
    await assert.rejects(
      h.manager.handle(
        command,
        remote(`${cwd}-other`, () => {}),
      ),
      /workspace changed/,
    );
    await assert.rejects(
      h.manager.handle(
        command,
        remote(cwd, () => {
          throw new Error('revoked');
        }),
      ),
      /revoked/,
    );
    await h.manager.handle(
      command,
      remote(cwd, () => {}),
    );
    assert.equal(outcome, 'applied');
    await pending;
  } finally {
    await h.dispose();
  }
});
