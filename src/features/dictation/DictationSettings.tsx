import { useEffect, useRef, useState } from 'react';
import { SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { Select } from '../../components/ui/Select';
import { dictationApi, type DictationKey, type DictationSettings as Settings } from './api';
import { refreshDictation, saveDictationSettings } from './runtime';
import { keysLabel } from '../../lib/shortcuts';
import { hostNoun } from '../../lib/hostComputer';

export default function DictationSettings() {
  const api = dictationApi();
  const [settings, setSettings] = useState<Settings>();
  const [installed, setInstalled] = useState(false);
  const [hasData, setHasData] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<{ received: number; total: number }>();
  const [error, setError] = useState('');
  const alive = useRef(false);
  const generation = useRef(0);
  const cancelling = useRef(false);
  const downloadGeneration = useRef(0);

  useEffect(() => {
    if (!api) return;
    alive.current = true;
    const current = ++generation.current;
    const isCurrent = () => alive.current && generation.current === current;
    let statusVersion = 0;
    const refreshModel = async () => {
      const version = ++statusVersion;
      const model = await api.modelStatus();
      if (!isCurrent() || version !== statusVersion) return;
      setInstalled(model.installed);
      setHasData(model.hasData);
      setDownloading(model.downloading);
      setProgress(model.progress ?? undefined);
      setError(model.error ? 'Download failed. Check your connection and try again.' : '');
      void refreshDictation();
    };
    const unsubscribe = api.onDownloadProgress((next) => {
      if (isCurrent()) setProgress(next);
    });
    const unsubscribeModel = api.onModelStatusChanged(() => {
      void refreshModel().catch(() => {
        if (isCurrent()) setError('Voice model status could not load.');
      });
    });
    void Promise.all([api.getSettings(), refreshModel()])
      .then(([next]) => {
        if (!isCurrent()) return;
        setSettings(next);
        setLoading(false);
      })
      .catch(() => {
        if (isCurrent()) {
          setLoading(false);
          setError('Voice input settings could not load.');
        }
      });
    return () => {
      alive.current = false;
      generation.current++;
      unsubscribe();
      unsubscribeModel();
    };
  }, [api]);

  if (!api) return null;
  const save = async (next: Settings) => {
    const current = generation.current;
    setSaving(true);
    setError('');
    try {
      await saveDictationSettings(next);
      if (alive.current && current === generation.current) setSettings(next);
    } catch {
      if (alive.current && current === generation.current)
        setError('Could not save voice input settings.');
    } finally {
      if (alive.current && current === generation.current) setSaving(false);
    }
  };
  const download = async () => {
    const view = generation.current;
    const current = ++downloadGeneration.current;
    cancelling.current = false;
    setDownloading(true);
    setProgress(undefined);
    setError('');
    try {
      await api.downloadModel();
    } catch {
      if (alive.current && view === generation.current && current === downloadGeneration.current) {
        setDownloading(false);
        setProgress(undefined);
        const wasCancelled = () => cancelling.current;
        if (!wasCancelled()) setError('Download failed. Check your connection and try again.');
      }
    }
  };
  const cancelDownload = async () => {
    const current = generation.current;
    cancelling.current = true;
    try {
      await api.cancelDownload();
    } catch {
      cancelling.current = false;
      if (alive.current && current === generation.current)
        setError('Could not cancel the download.');
    }
  };
  const remove = async () => {
    const current = generation.current;
    setSaving(true);
    setError('');
    try {
      await api.deleteModel();
      if (alive.current && current === generation.current) {
        setInstalled(false);
        setHasData(false);
      }
      void refreshDictation();
    } catch {
      if (alive.current && current === generation.current)
        setError('Could not delete the voice model.');
    } finally {
      if (alive.current && current === generation.current) setSaving(false);
    }
  };
  const percent = progress?.total
    ? Math.min(100, Math.floor((progress.received * 100) / progress.total))
    : 0;
  return (
    <>
      <SectionHeader title="Voice input" />
      <Card className="mb-8">
        <SettingRow
          label="Voice input"
          description={`Speak into any chat without sending automatically. Speech stays on this ${hostNoun()}. Add punctuation yourself.`}
          switchControl
        >
          <Switch
            label="Voice input"
            checked={settings?.enabled ?? false}
            disabled={loading || saving || !settings}
            onChange={(enabled) => {
              if (settings) void save({ ...settings, enabled });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Dictation key"
          description="Hold to speak, or tap once to start and again to finish. Escape cancels."
        >
          <Select<DictationKey>
            label="Dictation key"
            value={settings?.key ?? 'AltRight'}
            disabled={loading || saving || !settings}
            options={[
              { value: 'AltRight', label: keysLabel('Right ⌥', 'Right Alt') },
              { value: 'MetaRight', label: keysLabel('Right ⌘', 'Right Super') },
              { value: 'ControlRight', label: keysLabel('Right ⌃', 'Right Ctrl') },
            ]}
            onChange={(key) => {
              if (settings) void save({ ...settings, key });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Voice model"
          description={
            downloading
              ? `Downloading… ${String(percent)}%`
              : installed
                ? 'Downloaded. Works offline.'
                : hasData
                  ? 'A partial download is saved. Resume or delete it.'
                  : 'Download approximately 176 MB to use voice input offline.'
          }
        >
          {downloading ? (
            <Button size="sm" variant="secondary" onClick={() => void cancelDownload()}>
              Cancel
            </Button>
          ) : installed ? (
            <Button size="sm" variant="secondary" disabled={saving} onClick={() => void remove()}>
              Delete
            </Button>
          ) : (
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={loading || saving}
                onClick={() => void download()}
              >
                {error ? 'Retry' : hasData ? 'Resume' : 'Download'}
              </Button>
              {hasData && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={saving}
                  onClick={() => void remove()}
                >
                  Delete
                </Button>
              )}
            </div>
          )}
        </SettingRow>
        {error && (
          <p role="alert" className="px-4 pb-3 text-body text-danger">
            {error}
          </p>
        )}
      </Card>
    </>
  );
}
