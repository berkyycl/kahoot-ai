// Matches a short free-form answer ("Paris", "True", "1945") to one of the shown options, locally.

// Letters that Unicode decomposition leaves alone.
const FOLD = { ı: 'i', ł: 'l', đ: 'd', ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', þ: 'th' };

const base = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[ıłđøæœßþ]/g, (c) => FOLD[c])
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

// How Kahoot and quiz makers label true/false (and yes/no) in common languages.
const TRUE_WORDS = new Set(
  [
    'true', 'yes', 'verdadero', 'verdadeiro', 'vrai', 'wahr', 'richtig', 'vero', 'waar', 'juist', 'doğru', 'evet',
    'prawda', 'benar', 'betul', 'sant', 'sandt', 'sann', 'tosi', 'igaz', 'pravda', 'adevărat', 'točno', 'đúng',
    'правда', 'верно', 'да', 'σωστό', 'σωστο', 'نعم', 'صح', 'صحيح', 'נכון', 'सही', 'हाँ', '正しい', 'はい', '对', '對',
    '正确', '正確', '是', '真', '참', '예', '맞음', 'จริง', 'ใช่',
  ].map(base),
);
const FALSE_WORDS = new Set(
  [
    'false', 'no', 'falso', 'faux', 'falsch', 'onwaar', 'onjuist', 'yanlış', 'hayır', 'fałsz', 'salah', 'falskt',
    'falsk', 'usant', 'usann', 'epätosi', 'hamis', 'nepravda', 'fals', 'netočno', 'sai', 'ложь', 'неверно', 'нет',
    'неправда', 'λάθος', 'λαθος', 'لا', 'خطأ', 'לא נכון', 'गलत', 'नहीं', '間違い', 'いいえ', '错', '錯', '错误',
    '錯誤', '否', '假', '거짓', '아니오', '틀림', 'เท็จ', 'ไม่ใช่',
  ].map(base),
);

export function normalize(text) {
  const n = base(text);
  if (TRUE_WORDS.has(n)) return 'true';
  if (FALSE_WORDS.has(n)) return 'false';
  return n;
}

// Scripts written without spaces between words, where word-by-word comparison doesn't work.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}]/u;

function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (UNSPACED.test(a + b) && Math.min(a.length, b.length) >= 2 && (a.includes(b) || b.includes(a))) return 0.85;
  const ta = new Set(a.split(' '));
  const tb = new Set(b.split(' '));
  const common = [...ta].filter((t) => tb.has(t)).length;
  if (!common) return 0;
  // One side contains the other word for word ("1945" / "in 1945").
  if (common === ta.size || common === tb.size) return 0.85;
  return common / new Set([...ta, ...tb]).size;
}

// Index of the option the answer clearly points to, or null when it's not a confident, unique match.
export function matchChoice(answer, choices) {
  const a = normalize(answer);
  if (!a) return null;
  const scores = choices.map((c) => similarity(a, normalize(c)));
  const [best, second = 0] = [...scores].sort((x, y) => y - x);
  if (best < 0.8 || best - second < 0.1) return null;
  return scores.indexOf(best);
}

// Index of the one option that says exactly the answer (ignoring case, accents and punctuation), or null.
export function exactChoice(answer, choices) {
  const a = normalize(answer);
  if (!a) return null;
  const hits = choices.flatMap((c, i) => (normalize(c) === a ? [i] : []));
  return hits.length === 1 ? hits[0] : null;
}
