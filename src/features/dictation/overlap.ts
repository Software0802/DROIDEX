import type { DictationResult } from '../../lib/desktopContract';

interface Aligned {
  characters: string;
  starts: number[];
  ends: number[];
  tokenStarts: number[];
  times: number[];
}

/** Returns a character map only when the model's tokens account for its text. */
function align(result: DictationResult): Aligned | undefined {
  if (result.tokens.length === 0 || result.tokens.length !== result.timestamps.length) return;
  let characters = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (const character of result.text) {
    const start = offset;
    offset += character.length;
    if (!/[\p{L}\p{N}]/u.test(character)) continue;
    const lowered = character.toLowerCase();
    if (lowered.length !== 1) return;
    characters += lowered;
    starts.push(start);
    ends.push(offset);
  }
  let tokenText = '';
  const tokenStarts: number[] = [];
  const times: number[] = [];
  let lastTime = -1;
  for (let index = 0; index < result.tokens.length; index++) {
    const token = result.tokens.at(index);
    const time = result.timestamps.at(index);
    if (token === undefined || time === undefined || !Number.isFinite(time) || time < lastTime)
      return;
    lastTime = time;
    tokenStarts.push(tokenText.length);
    const letters = Array.from(token)
      .filter((char) => /[\p{L}\p{N}]/u.test(char))
      .join('')
      .toLowerCase();
    tokenText += letters;
    times.push(...Array.from({ length: letters.length }, () => time));
  }
  if (tokenText !== characters) return;
  return { characters, starts, ends, tokenStarts, times };
}

function withinOneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length >= b.length) i++;
    if (b.length >= a.length) j++;
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Removes only a time-aligned repeat; differences remain marked for review. */
export function joinOverlap(
  previous: DictationResult,
  previousSeconds: number,
  next: DictationResult,
  overlapSeconds: number,
): { text: string; uncertain: boolean } {
  if (!previous.text || !next.text || overlapSeconds <= 0)
    return { text: next.text, uncertain: false };
  const a = align(previous);
  const b = align(next);
  if (!a || !b) return { text: next.text, uncertain: true };
  // CTC timestamps can lag across independently decoded windows; allow 0.75s
  // on either side, then verify both matched endpoints against absolute time.
  const tolerance = 0.75;
  const firstPrevious = previous.timestamps.findIndex(
    (time) => time >= previousSeconds - overlapSeconds - tolerance,
  );
  let lastNext = -1;
  for (let i = 0; i < next.timestamps.length; i++) {
    if ((next.timestamps[i] ?? Infinity) <= overlapSeconds + tolerance) lastNext = i;
  }
  if (firstPrevious < 0 || lastNext < 0) return { text: next.text, uncertain: false };
  const suffix = a.characters.slice(a.tokenStarts[firstPrevious] ?? 0);
  const prefix = b.characters.slice(0, b.tokenStarts[lastNext + 1] ?? b.characters.length);
  if (!suffix || !prefix) return { text: next.text, uncertain: false };
  const offset = previousSeconds - overlapSeconds;
  // A unique long exact match can calibrate the model's timestamps, which may
  // drift by up to 0.75s between independently decoded overlapping windows.
  const matchingTime = (length: number): boolean => {
    const common = prefix.slice(0, length);
    if (!suffix.endsWith(common)) return false;
    const before = a.times.at(a.times.length - length);
    const beforeEnd = a.times.at(-1);
    const after = b.times.at(0);
    const afterEnd = b.times.at(length - 1);
    if (
      before === undefined ||
      beforeEnd === undefined ||
      after === undefined ||
      afterEnd === undefined
    )
      return false;
    const startDelta = before - offset - after;
    const endDelta = beforeEnd - offset - afterEnd;
    return (
      Math.abs(startDelta) <= tolerance &&
      Math.abs(endDelta) <= tolerance &&
      Math.abs(startDelta - endDelta) <= tolerance
    );
  };
  const matchingLengths: number[] = [];
  for (let length = 1; length <= Math.min(suffix.length, prefix.length); length++) {
    if (matchingTime(length)) matchingLengths.push(length);
  }
  const candidate = (previousLength: number, nextLength: number, approximate: boolean) => {
    const common = prefix.slice(0, nextLength);
    const confident = /\p{Script=Han}/u.test(common)
      ? nextLength >= (approximate ? 4 : 2)
      : nextLength >= (approximate ? 8 : 4);
    const end = b.ends.at(nextLength - 1);
    if (!confident || end === undefined) return;
    // Do not cut a word into two differently spaced pieces.
    const last = next.text.slice(end - 1, end);
    const after = next.text.slice(end, end + 1);
    if (/[\p{Script=Latin}\p{N}]/u.test(last) && /[\p{Script=Latin}\p{N}]/u.test(after)) return;
    const startA = a.times.at(a.times.length - previousLength);
    const endA = a.times.at(-1);
    const startB = b.times.at(0);
    const endB = b.times.at(nextLength - 1);
    if (
      startA === undefined ||
      endA === undefined ||
      startB === undefined ||
      endB === undefined ||
      Math.abs(startA - offset - startB) > tolerance ||
      Math.abs(endA - offset - endB) > tolerance
    )
      return;
    // Timestamp tolerance finds candidate correspondence; deletion itself is
    // limited to characters whose timestamps lie in both actual PCM overlaps.
    const previousOffset = a.characters.length - previousLength;
    const earlier = suffix.slice(-previousLength);
    const later = prefix.slice(0, nextLength);
    const phrase = next.text.slice(0, end).trim();
    const longChinese = /\p{Script=Han}{6}/u.test(common);
    const englishPhrase = /^(?:[A-Za-z]{2,}\s+)+[A-Za-z]{2,}$/u.test(phrase);
    const calibrated =
      !approximate &&
      matchingLengths.length === 1 &&
      matchingLengths[0] === nextLength &&
      (longChinese || englishPhrase);
    let i = 0;
    let j = 0;
    const remove = new Set<number>();
    while (i < earlier.length && j < later.length) {
      if (earlier[i] !== later[j]) {
        if (earlier.length >= later.length) i++;
        if (later.length >= earlier.length) j++;
        continue;
      }
      const atA = a.times.at(previousOffset + i);
      const atB = b.times.at(j);
      if (atA !== undefined && atB !== undefined) {
        const inPrevious = atA >= offset && atA <= previousSeconds;
        const inNext = atB >= 0 && atB <= overlapSeconds;
        if (
          ((inPrevious && inNext) || (calibrated && (inPrevious || inNext))) &&
          Math.abs(atA - offset - atB) <= tolerance
        )
          remove.add(j);
      }
      i++;
      j++;
    }
    // English subwords form one word; retain all of it if any letter cannot
    // be safely removed, including a letter beyond the matched region.
    for (let index = 0; index < nextLength; ) {
      if (!/[\p{Script=Latin}\p{N}]/u.test(b.characters[index] ?? '')) {
        index++;
        continue;
      }
      let last = index + 1;
      while (
        last < b.characters.length &&
        /[\p{Script=Latin}\p{N}]/u.test(b.characters[last] ?? '') &&
        b.starts[last] === b.ends[last - 1]
      )
        last++;
      let whole = last <= nextLength;
      for (let at = index; at < Math.min(last, nextLength); at++)
        if (!remove.has(at)) whole = false;
      if (!whole) for (let at = index; at < Math.min(last, nextLength); at++) remove.delete(at);
      index = last;
    }
    let text = '';
    let cursor = 0;
    for (const at of [...remove].sort((left, right) => left - right)) {
      const start = b.starts.at(at);
      const endAt = b.ends.at(at);
      if (start === undefined || endAt === undefined) continue;
      text += next.text.slice(cursor, start);
      cursor = endAt;
    }
    text += next.text.slice(cursor);
    return { text: text.trimStart(), uncertain: approximate || remove.size !== nextLength };
  };
  for (let length = Math.min(suffix.length, prefix.length); length > 0; length--) {
    if (!suffix.endsWith(prefix.slice(0, length))) continue;
    const result = candidate(length, length, false);
    if (result) return result;
  }
  // At most one character differs: retain the earlier version, mark it, and
  // avoid duplicating the entire phrase. Never silently hide the disagreement.
  for (let length = Math.min(suffix.length, prefix.length); length >= 4; length--) {
    for (const prevLength of [length + 1, length, length - 1]) {
      if (
        prevLength < 4 ||
        prevLength > suffix.length ||
        !withinOneEdit(suffix.slice(-prevLength), prefix.slice(0, length))
      )
        continue;
      const result = candidate(prevLength, length, true);
      if (result) return result;
    }
  }
  return { text: next.text, uncertain: true };
}
