import { useLayoutEffect, type RefObject } from 'react';
import {
  offerDictationField,
  spaceDictation,
  type DictationField,
} from '../../features/dictation/fields';
import { attachDictation } from '../../features/dictation/runtime';
import { useVoiceCallActive } from '../../features/voice/VoiceProvider';
import { diffEdit } from './composerEditorSync';

export default function TextareaDictation({
  textareaRef,
  changeRef,
  onField,
}: {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  changeRef: RefObject<(value: string) => void>;
  onField: (field: DictationField | null) => void;
}) {
  const isCallActive = useVoiceCallActive();
  useLayoutEffect(() => {
    const input = textareaRef.current;
    if (!input) return;
    let anchor: { offset: number; value: string } | undefined;
    const field: DictationField = {
      element: () => input,
      begin: () => {
        anchor = {
          offset:
            input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd,
          value: input.value,
        };
      },
      insert: (text) => {
        const words = text.trim();
        if (!anchor || !words) return;
        const value = input.value;
        // Keep the original insertion point attached to the draft as it is edited.
        const edit = diffEdit(anchor.value, value);
        let offset = anchor.offset;
        if (edit && edit.from <= offset) {
          offset = Math.max(edit.from, offset - (edit.to - edit.from)) + edit.insert.length;
        }
        const insertion = spaceDictation(words, value.charAt(offset - 1), value.charAt(offset));
        input.setRangeText(insertion, offset, offset, 'preserve');
        anchor = { offset: offset + insertion.length, value: input.value };
        changeRef.current(input.value);
      },
      cancel: () => {
        anchor = undefined;
      },
    };
    const withdraw = offerDictationField(field);
    const detach = attachDictation(isCallActive);
    onField(field);
    return () => {
      withdraw();
      detach();
      onField(null);
    };
  }, [textareaRef, changeRef, onField, isCallActive]);
  return null;
}
