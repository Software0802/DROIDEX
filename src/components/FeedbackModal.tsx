import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bug,
  CircleCheck,
  CircleCheckFilled,
  Copy,
  Ellipsis,
  ShieldCheck,
  ThumbsDown,
  ThumbsUp,
  X,
  type IconComponent,
} from '@droidex/icons';
import type {
  FeedbackAttachmentData,
  FeedbackAttachments,
  FeedbackCategory,
  FeedbackReportRequest,
} from '../lib/desktopContract';
import { previewFeedbackAttachments, submitFeedbackReport } from '../lib/feedbackReport';
import { ImageLightbox } from './media/ImageLightbox';
import { Button } from './ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from './ui/Dialog';
import { Input } from './ui/Field';
import { Kbd } from './ui/Kbd';
import { keysLabel } from '../lib/shortcuts';
import { systemName } from '../lib/hostComputer';

const CATEGORIES: {
  value: FeedbackCategory;
  label: string;
  icon: IconComponent;
}[] = [
  { value: 'bug', label: 'Bug', icon: Bug },
  { value: 'bad_result', label: 'Bad result', icon: ThumbsDown },
  { value: 'good_result', label: 'Good result', icon: ThumbsUp },
  { value: 'safety', label: 'Safety', icon: ShieldCheck },
  { value: 'other', label: 'Other', icon: Ellipsis },
];

const ATTACHMENTS = [
  ['sessionLog', 'Recent session log'],
  ['screenshot', 'Screenshot'],
  ['appState', 'App state'],
] as const;

interface FeedbackModalProps {
  initialReport: FeedbackReportRequest;
  onClose: () => void;
}

export function FeedbackModal({ initialReport, onClose }: FeedbackModalProps) {
  const [category, setCategory] = useState(initialReport.category);
  const [description, setDescription] = useState(initialReport.description);
  const [attachments, setAttachments] = useState<FeedbackAttachments>({
    sessionLog: true,
    screenshot: false,
    appState: true,
  });
  const [preview, setPreview] = useState<FeedbackAttachmentData | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [reportId, setReportId] = useState('');
  const [copied, setCopied] = useState(false);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const reportIdRef = useRef<HTMLInputElement>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const previewAttempt = useRef(0);
  const editRef = useRef<HTMLButtonElement>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!copied) return;
    const timeout = window.setTimeout(() => {
      setCopied(false);
    }, 1_800);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [copied]);

  useEffect(() => {
    if (reportId) copyButtonRef.current?.focus();
    else if (preview) editRef.current?.focus();
    else descriptionRef.current?.focus();
  }, [reportId, preview]);

  const resetPreview = () => {
    previewAttempt.current++;
    setPreparing(false);
    setPreview(null);
    setError('');
  };

  const details = description.trim();
  const valid = details.length >= 5 && details.length <= 2_000;
  const prepare = async () => {
    if (!valid || preparing) return;
    const attempt = ++previewAttempt.current;
    setPreparing(true);
    setError('');
    try {
      const data = await previewFeedbackAttachments(attachments);
      if (attempt === previewAttempt.current) setPreview(data);
    } catch (reason) {
      if (attempt === previewAttempt.current) {
        setError(reason instanceof Error ? reason.message : 'Could not preview the report.');
      }
    } finally {
      if (attempt === previewAttempt.current) setPreparing(false);
    }
  };

  const submit = async () => {
    if (!preview || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      const receipt = await submitFeedbackReport(
        { category, description: details },
        preview,
        attachments,
      );
      setPreview(null);
      setReportId(receipt.reportId);
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : 'The report could not be delivered.',
      );
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const copyReportId = async () => {
    try {
      await navigator.clipboard.writeText(reportId);
      setError('');
      setCopied(true);
    } catch {
      setError('Copy failed. Select the report ID and copy it manually.');
      reportIdRef.current?.focus();
      reportIdRef.current?.select();
    }
  };

  const errorNote = error && (
    <p role="alert" className="mt-3 text-body text-danger">
      {error}
    </p>
  );

  const toggle = (key: keyof FeedbackAttachments, label: string) => (
    <label key={key} className="flex min-h-control-sm items-center gap-2 text-body text-secondary">
      <input
        type="checkbox"
        checked={attachments[key]}
        disabled={submitting}
        onChange={(event) => {
          if (preview) setError('');
          else resetPreview();
          setAttachments({ ...attachments, [key]: event.target.checked });
        }}
        className="accent-accent"
      />
      {label}
    </label>
  );

  return (
    <Dialog
      size="form"
      onClose={onClose}
      dismissible={!submitting}
      initialFocusRef={descriptionRef}
      aria-busy={submitting || preparing}
    >
      {reportId && (
        <div aria-live="polite">
          <CircleCheck className="size-icon-md text-success" aria-hidden="true" />
          <DialogTitle className="mt-3">Report accepted</DialogTitle>
          <p className="mt-1 text-body text-secondary">
            Keep this report ID if you need to follow up with support.
          </p>
          <div className="mt-4 flex items-center gap-2">
            <Input
              ref={reportIdRef}
              aria-label="Report ID"
              readOnly
              value={reportId}
              onFocus={(event) => {
                event.currentTarget.select();
              }}
              className="tabular-nums"
            />
            <Button
              ref={copyButtonRef}
              icon={copied ? CircleCheckFilled : Copy}
              onClick={() => void copyReportId()}
            >
              {copied ? 'Copied' : 'Copy ID'}
            </Button>
          </div>
          {errorNote}
          <DialogActions>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </DialogActions>
        </div>
      )}
      {preview && (
        <>
          <DialogTitle>Preview feedback</DialogTitle>
          <p className="mt-1 text-body text-secondary">
            Review your report and uncheck any attachment you want to leave out.
          </p>
          <DialogBody className="space-y-4" tabIndex={0}>
            <div>
              <div className="text-label text-secondary">
                {CATEGORIES.find((option) => option.value === category)?.label}
              </div>
              <p className="mt-1 select-text whitespace-pre-wrap break-words text-body text-primary">
                {details}
              </p>
            </div>
            <p className="text-caption text-muted">
              Reports go to DROIDEX via Sentry with a random ID, app and {systemName()} versions,
              architecture and runtime versions. The ID is unique to this report when automatic
              diagnostics are off.
            </p>
            {ATTACHMENTS.map(([key, label]) => (
              <AttachmentPreview
                key={key}
                data={preview[key]}
                checked={attachments[key]}
                disabled={submitting}
              >
                {toggle(key, label)}
              </AttachmentPreview>
            ))}
            {!Object.values(attachments).some(Boolean) && (
              <p className="text-body text-secondary">No optional attachments.</p>
            )}
          </DialogBody>
          {errorNote}
          <DialogActions>
            <Button variant="ghost" onClick={onClose} disabled={submitting} className="mr-auto">
              Cancel
            </Button>
            <Button ref={editRef} onClick={resetPreview} disabled={submitting}>
              Edit
            </Button>
            <Button
              variant="primary"
              onClick={(event) => {
                // A double-click on Preview must not submit the newly opened report.
                if (event.detail < 2) void submit();
              }}
              disabled={submitting}
              aria-live="polite"
            >
              {submitting ? 'Sending…' : 'Submit report'}
            </Button>
          </DialogActions>
        </>
      )}
      {!reportId && !preview && (
        <>
          <div className="flex items-start justify-between gap-4">
            <div>
              <DialogTitle>Share feedback</DialogTitle>
              <p className="mt-1 text-body text-secondary">
                Tell us what happened. You can review everything you include before sending.
              </p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              onClick={onClose}
              aria-label="Close feedback"
              className="-mr-2 -mt-1"
            />
          </div>

          <DialogBody>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Feedback category">
              {CATEGORIES.map((option) => (
                <Button
                  key={option.value}
                  size="sm"
                  shape="round"
                  icon={option.icon}
                  aria-pressed={category === option.value}
                  onClick={() => {
                    resetPreview();
                    setCategory(option.value);
                  }}
                >
                  {option.label}
                </Button>
              ))}
            </div>

            <label className="mt-4 flex flex-col gap-2">
              <span className="text-label text-secondary">Details</span>
              <textarea
                ref={descriptionRef}
                value={description}
                maxLength={2_000}
                onChange={(event) => {
                  resetPreview();
                  setDescription(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (
                    !event.nativeEvent.isComposing &&
                    (event.metaKey || event.ctrlKey) &&
                    event.key === 'Enter'
                  ) {
                    event.preventDefault();
                    void prepare();
                  }
                }}
                placeholder="What happened? What did you expect instead?"
                className="h-40 w-full resize-none rounded-md bg-field px-3 py-2 text-body text-primary transition-colors duration-150 ease-out placeholder:text-muted enabled:hover:bg-active disabled:opacity-40"
              />
            </label>
            <div className="mt-1.5 flex items-start justify-between gap-4">
              <p className="text-caption text-muted">
                Use 5 to 2,000 characters. Leave out passwords and other secrets.
              </p>
              <span className="shrink-0 text-caption tabular-nums text-muted">
                {description.length}/2000
              </span>
            </div>
            {errorNote}

            <div className="mt-6">
              <div className="mb-2 text-label text-secondary">Include with this report</div>
              <div className="flex flex-wrap gap-4">
                {ATTACHMENTS.map(([key, label]) => toggle(key, label))}
              </div>
              <p className="mt-1.5 text-caption text-muted">
                Optional. Session log and app state contain anonymized operational facts only. The
                screenshot captures the full app window, which may include chats, file paths, and
                browser content. Uncheck all to exclude these optional attachments.
              </p>
            </div>
          </DialogBody>

          <DialogActions>
            <span className="mr-auto flex items-center gap-2 text-caption text-muted">
              <Kbd>{keysLabel('⌘↵', 'Ctrl+↵')}</Kbd>
              to preview
            </span>
            <Button
              variant="primary"
              onClick={() => void prepare()}
              disabled={!valid || preparing}
              aria-live="polite"
            >
              {preparing ? 'Preparing…' : 'Preview report'}
            </Button>
          </DialogActions>
        </>
      )}
    </Dialog>
  );
}

function AttachmentPreview({
  data,
  checked,
  disabled,
  children,
}: {
  data: FeedbackAttachmentData[keyof FeedbackAttachmentData];
  checked: boolean;
  disabled: boolean;
  children: ReactNode;
}) {
  const [zoomed, setZoomed] = useState(false);
  if (data === undefined) return null;
  if (typeof data !== 'string') {
    return (
      <div>
        {children}
        {checked && (
          <pre
            tabIndex={0}
            className="max-h-40 select-text overflow-auto whitespace-pre-wrap break-all rounded-md bg-field p-3 font-mono text-caption text-primary"
          >
            {JSON.stringify(data, null, 2)}
          </pre>
        )}
      </div>
    );
  }
  const src = `data:image/png;base64,${data}`;
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {children}
        {checked && (
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => {
              setZoomed(true);
            }}
          >
            Enlarge screenshot
          </Button>
        )}
      </div>
      {checked && <img src={src} alt="App window screenshot" className="w-full rounded-md" />}
      {zoomed && (
        <ImageLightbox
          src={src}
          label="Screenshot"
          onClose={() => {
            setZoomed(false);
          }}
        />
      )}
    </div>
  );
}
