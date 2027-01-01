export interface DictationField {
  element(): HTMLElement | null;
  begin(): void;
  insert(text: string): void;
  cancel(): void;
}

const fields = new Set<DictationField>();
const removalListeners = new Set<(field: DictationField) => void>();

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
