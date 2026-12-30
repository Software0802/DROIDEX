const { normalizeAttachmentData } = require('./diagnostics.cjs');
const { isRemoteSender } = require('./remoteDesktop.cjs');

const MAX_SCREENSHOT_BYTES = 500_000;
const MIN_SCREENSHOT_WIDTH = 300;

// A large window's picture is made smaller until it fits the size a report may carry.
function fittingPng(image) {
  let { width } = image.getSize();
  let png = image.toPNG();
  while (png.length > MAX_SCREENSHOT_BYTES && width > MIN_SCREENSHOT_WIDTH) {
    width = Math.round(width * 0.75);
    png = image.resize({ width }).toPNG();
  }
  return png.length <= MAX_SCREENSHOT_BYTES ? png : null;
}

function registerDiagnosticsIpc({ desktopIpc, diagnostics }) {
  desktopIpc.handle('feedback-preview', async ({ data, screenshot }, sender) => {
    if (isRemoteSender(sender)) throw new Error('Feedback is available only in the desktop app.');
    const preview = normalizeAttachmentData(data);
    if (screenshot !== true) return preview;

    let timer;
    try {
      const image = await Promise.race([
        sender.capturePage(),
        new Promise((_, reject) => {
          timer = setTimeout(reject, 3_000);
        }),
      ]);
      const png = image.isEmpty() ? null : fittingPng(image);
      if (png?.length) return { ...preview, screenshot: png.toString('base64') };
    } catch {
      // A failed capture must be retried or explicitly removed before sending.
    } finally {
      clearTimeout(timer);
    }
    throw new Error('Could not capture the window. Try again or uncheck Screenshot.');
  });
  desktopIpc.handle('feedback-report', (report, sender) => {
    if (isRemoteSender(sender)) throw new Error('Feedback is available only in the desktop app.');
    const screenshot = report?.attachmentData?.screenshot;
    if (screenshot !== undefined && typeof screenshot !== 'string') {
      throw new Error('Feedback screenshot must be a base64 PNG.');
    }
    const screenshotPng = screenshot ? Buffer.from(screenshot, 'base64') : null;
    if (screenshotPng && screenshotPng.length > MAX_SCREENSHOT_BYTES) {
      throw new Error('Feedback screenshot is too large.');
    }
    return diagnostics.reportFeedback(report, { screenshotPng });
  });
  desktopIpc.handle('diagnostics-preference-get', () => {
    return diagnostics.automaticDiagnosticsPreference();
  });
  desktopIpc.handle('diagnostics-preference-set', async ({ enabled }) => {
    return diagnostics.setAutomaticDiagnosticsEnabled(enabled);
  });
}

module.exports = { registerDiagnosticsIpc };
