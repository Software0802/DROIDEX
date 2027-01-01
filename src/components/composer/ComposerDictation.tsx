import { lazy } from 'react';

// The microphone and recognition controller load alongside the editor.
export const DictationButton = lazy(() => import('../../features/dictation/DictationButton'));
export const DictationNotice = lazy(() => import('../../features/dictation/DictationNotice'));
