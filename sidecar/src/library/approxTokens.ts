/* Chinese, Japanese and Korean text takes about a token a character, where
   four characters of other text share one. */
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/gu;

/** A rough token count, always shown as an estimate. */
export function approxTokens(text: string): number {
  let wide = 0;
  const rest = text.replace(WIDE, () => {
    wide += 1;
    return '';
  });
  return wide + Math.ceil(rest.length / 4);
}
