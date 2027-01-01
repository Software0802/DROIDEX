export interface DictationField {
  element(): HTMLElement | null;
  begin(): void;
  insert(text: string): void;
  cancel(): void;
}

const fields = new Set<DictationField>();
const removalListeners = new Set<(field: DictationField) => void>();

export function spaceDictation(words: string, before: string, after: string): string {
  const isWord = (char: string) => /[\p{Script=Latin}\p{N}]/u.test(char);
  const lead = isWord(before) && isWord(words.charAt(0)) ? ' ' : '';
  const tail = isWord(after) && isWord(words.charAt(words.length - 1)) ? ' ' : '';
  return `${lead}${words}${tail}`;
}

export function offerDictationField(field: DictationField): () => void {
  fields.add(field);
  return () => {
    field.cancel();
    fields.delete(field);
    for (const listener of removalListeners) listener(field);
  };
}

export function onFieldRemoved(listener: (field: DictationField) => void): () => void {
  removalListeners.add(listener);
  return () => {
    removalListeners.delete(listener);
  };
}

export function focusedDictationField(): DictationField | undefined {
  const active = document.activeElement;
  for (const field of fields) {
    if (active && field.element()?.contains(active)) return field;
  }
  return undefined;
}
