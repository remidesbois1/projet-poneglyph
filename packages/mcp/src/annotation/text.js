/** Unifies the characters a language model writes differently from the validated chapters. */
export function normalizeText(text) {
  return text
    .replace(/\u2026/g, '...')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/\u00ab\s*|\s*\u00bb|[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

const RULES = [
  [/[^\s!?"(][!?]/u, 'a space is missing before "!" or "?"'],
  [/\S[:;]/u, 'a space is missing before ":" or ";"'],
  [/\s[,.]/u, 'there is a space before a comma, a full stop or an ellipsis'],
  [/[,!?](?=\p{L})/u, 'a space is missing after a punctuation mark'],
  [/(?<!\.)\.{2}(?!\.)|\.{4,}/u, 'an ellipsis has three dots'],
  [/^["(]?\p{Ll}/u, 'the bubble starts with a lower-case letter'],
  [/[.!?]\s+["(]?\p{Ll}/u, 'a lower-case letter follows ".", "!" or "?"'],
  [/(?<![\p{L}.])\p{Lu}{3,}(?!\p{L})/u, 'a word is in capitals: use natural case'],
  [/(?<!\p{L})(?:coeur|oeu|soeur|oeil|voeu|noeud|boeuf|moeurs|aetern)/iu, 'use the ligature "œ" or "æ"'],
  [/[^\p{L}\p{M}\d\s.,!?:;'"()&%°*+\-–~#€$/]/u, 'there is an unusual character'],
];

/** Departures from the writing conventions of the validated chapters. */
export function lintText(text, knownNames = []) {
  const problems = RULES.filter(([pattern]) => pattern.test(text)).map(([, message]) => message);
  for (const name of knownNames) {
    const lower = name.toLocaleLowerCase('fr-FR');
    if (lower !== name && new RegExp(`(?<!\\p{L})${lower}(?!\\p{L})`, 'u').test(text)) problems.push(`"${lower}" may be the name ${name}`);
  }
  return problems;
}

/** Single words of the character names; the ones that are also common words would only raise false alarms. */
export function nameWords(characters) {
  const common = new Set(['carotte', 'gin', 'merry', 'oignon', 'pearl', 'piment', 'smack', 'tigré', 'monkey', 'don', 'gol', 'roux']);
  return [...new Set(characters.flatMap((name) => name.split(/[\s.]+/)))]
    .filter((word) => word.length > 2 && /^\p{Lu}/u.test(word) && !common.has(word.toLocaleLowerCase('fr-FR')));
}
