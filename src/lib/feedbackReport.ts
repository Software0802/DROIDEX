import type {
  FeedbackAttachments,
  FeedbackAttachmentData,
  FeedbackReportRequest,
} from './desktopContract';
import { desktopApi } from './desktop';
import { getSessionLog, getCurrentAppState } from './rendererDiagnostics';

export function feedbackDraftFromCommand(text: string): FeedbackReportRequest | null {
  const match = /^\/(bug|feedback)(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return null;
  return { category: match[1] === 'bug' ? 'bug' : 'other', description: match.at(2)?.trim() ?? '' };
}

export async function previewFeedbackAttachments(attachments: FeedbackAttachments) {
  const desktop = desktopApi();
  if (!desktop) throw new Error('Feedback is available only in the desktop app.');
  const data: FeedbackAttachmentData = {};
  if (attachments.sessionLog) data.sessionLog = getSessionLog();
  if (attachments.appState) data.appState = { ...getCurrentAppState() };
  return desktop.previewFeedbackAttachments(data, attachments.screenshot);
}

export async function submitFeedbackReport(
  report: FeedbackReportRequest,
  preview: FeedbackAttachmentData,
  attachments: FeedbackAttachments,
) {
  const desktop = desktopApi();
  if (!desktop) throw new Error('Feedback is available only in the desktop app.');
  const data: FeedbackAttachmentData = {};
  if (attachments.sessionLog) data.sessionLog = preview.sessionLog;
  if (attachments.appState) data.appState = preview.appState;
  if (attachments.screenshot) data.screenshot = preview.screenshot;
  return desktop.submitFeedbackReport({
    ...report,
    attachmentData: Object.keys(data).length ? data : undefined,
  });
}
