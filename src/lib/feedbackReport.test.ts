import assert from 'node:assert/strict';
import test from 'node:test';
import type { FeedbackAttachmentData, FeedbackReportRequest } from './desktopContract';
import { previewFeedbackAttachments, submitFeedbackReport } from './feedbackReport';
import {
  addDiagnosticsBreadcrumb,
  setDiagnosticsContext,
  __resetDiagnosticsForTest,
} from './rendererDiagnostics';

test('feedback sends only the checked parts of the preview even if the session changes', async (t) => {
  __resetDiagnosticsForTest();
  const reports: FeedbackReportRequest[] = [];
  const originalWindow = globalThis.window;
  Object.assign(globalThis, {
    window: {
      droidex: {
        previewFeedbackAttachments: async (data: FeedbackAttachmentData, screenshot: boolean) =>
          screenshot ? { ...data, screenshot: 'png' } : data,
        submitFeedbackReport: async (report: FeedbackReportRequest) => {
          reports.push(report);
          return { reportId: 'RPT-1', userId: 'USR-1', eventId: 'EVT-1' };
        },
      },
    },
  });
  t.after(() => {
    globalThis.window = originalWindow;
    __resetDiagnosticsForTest();
  });

  const draft: FeedbackReportRequest = { category: 'bug', description: 'crashed on switch' };
  const all = { sessionLog: true, appState: true, screenshot: true };
  const none = { sessionLog: false, appState: false, screenshot: false };
  addDiagnosticsBreadcrumb('session', 'mode changed to spec');
  setDiagnosticsContext({ interactionMode: 'spec', view: 'chat' });
  assert.deepEqual(await previewFeedbackAttachments(none), {});
  const preview = await previewFeedbackAttachments(all);
  assert.equal(reports.length, 0);
  assert.equal(preview.sessionLog?.length, 1);
  assert.equal(preview.sessionLog?.[0]?.message, 'mode changed to spec');
  assert.deepEqual(preview.appState, { interactionMode: 'spec', view: 'chat' });
  assert.equal(preview.screenshot, 'png');

  addDiagnosticsBreadcrumb('session', 'later event');
  setDiagnosticsContext({ view: 'later view' });
  await submitFeedbackReport(draft, preview, all);
  await submitFeedbackReport(draft, preview, { ...none, appState: true });
  await submitFeedbackReport(draft, preview, none);
  assert.deepEqual(reports[0], { ...draft, attachmentData: preview });
  assert.deepEqual(reports[1].attachmentData, { appState: preview.appState });
  assert.equal(reports[2].attachmentData, undefined);
});
