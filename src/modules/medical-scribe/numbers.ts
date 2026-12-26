const devanagari = '०१२३४५६७८९';
const words: Record<string, number> = {
  zero: 0,
  one: 1,
  once: 1,
  two: 2,
  twice: 2,
  three: 3,
  thrice: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  hundred: 100,
  thousand: 1000,
  half: 0.5,
  एक: 1,
  दुई: 2,
  तीन: 3,
  चार: 4,
  पाँच: 5,
  पाच: 5,
  छ: 6,
  सात: 7,
  आठ: 8,
  नौ: 9,
  दश: 10,
  दस: 10,
  एघार: 11,
  एउटा: 1,
  एउटै: 1,
  दुईवटा: 2,
  तीनवटा: 3,
  बाह्र: 12,
  तेह्र: 13,
  चौध: 14,
  पन्ध्र: 15,
  सोह्र: 16,
  सत्र: 17,
  अठार: 18,
  उन्नाइस: 19,
  बीस: 20,
  पच्चिस: 25,
  छब्बिस: 26,
  छब्बीस: 26,
  तीस: 30,
  चालीस: 40,
  पचास: 50,
  साठी: 60,
  सय: 100,
  हजार: 1000,
  आधा: 0.5,
};
/** NFC, lower case, Devanagari digits as ASCII, whitespace collapsed. */
export function plain(text: string) {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[०-९]/gu, (d) => String(devanagari.indexOf(d)))
    .replace(/\s+/gu, ' ')
    .trim();
}
/** Words without punctuation, for matching quotes and terms. */
export function loose(text: string) {
  return plain(text)
    .replace(/[^\p{L}\p{M}\p{N}.\s]/gu, ' ')
    .replace(/(?<!\d)\.|\.(?!\d)/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}
/**
 * Every number a text states, as digits or number words, including simple
 * multiples such as "पाँच सय" (500). Used to prove a value was spoken.
 */
export function numbers(text: string) {
  const out = new Set<number>();
  const tokens = loose(text).split(' ');
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    for (const m of t.matchAll(/\d+(?:\.\d+)?/gu)) out.add(Number(m[0]));
    // The Nepali copula छ at the end of a sentence is not a spoken six.
    if (
      t === 'छ' &&
      !/^(?:दिन|घण्टा|महिना|वर्ष|पटक|बजे|सय|हजार|चक्की|mg|ml)/u.test(
        tokens[i + 1] ?? '',
      )
    )
      continue;
    const w = words[t] ?? words[t.replace(/s$/u, '')];
    if (w === undefined) continue;
    out.add(w);
    if ((w === 100 || w === 1000) && i > 0) {
      const prev = Number(tokens[i - 1]) || words[tokens[i - 1]];
      if (prev) out.add(prev * w);
    }
  }
  return out;
}
