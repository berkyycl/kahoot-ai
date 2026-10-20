// What to ask for each kind of question, and how to read the reply. Provider-neutral.
import { exactChoice, matchChoice } from './match.js';

const ANY_LANGUAGE = 'The question can be in any language; read it carefully.';

// Options are lettered, not numbered: among years or sums, a model asked for an option's number often answers
// with the option itself. Kahoot has at most six options.
const LETTERS = 'ABCDEF';
const lettered = (choices) => choices.map((c, i) => `${LETTERS[i]}) ${c || '(image)'}`).join('\n');
// Drops quotes, Markdown emphasis, citation marks and a final period around a short answer.
const clean = (text) =>
  text
    .replace(/【[^】]*】/g, '')
    .replace(/[*_`]+/g, '')
    .trim()
    .replace(/^["'“”‘’«»]+|["'“”‘’«».]+$/g, '')
    .trim();
const noteLabel = (req) => (req.fromWeb ? 'Web research found this answer' : 'A first answer, given without the options');
const withOptions = (req) =>
  `${req.question}\n\n${lettered(req.choices)}` + (req.note ? `\n\n${noteLabel(req)}: ${req.note}` : '');

// Replies that used web search can start with page snippets; the answer is on the last "FINAL:" line.
const finalLine = (text) =>
  [...text.matchAll(/\bFINAL\b[^\n:]{0,10}:\s*([^\n]+)/gi)].at(-1)?.[1] ?? text.trim().split('\n').at(-1) ?? '';
const optionAt = (letter, req) => {
  const index = LETTERS.indexOf(letter);
  return index >= 0 && index < req.choices.length ? index : null;
};
// The option letters in a reply, in order. A letter counts when no Latin letter or digit touches it: the C of
// "答案是C" and "정답은 C입니다" counts, the B of "Bélgica" doesn't; full-width letters are folded first. A reply of
// only lowercase letters ("a, c") counts too. `mark` is what follows the letter: ")", "." or ":", "" at the end of
// the reply, or null.
function lettersIn(text, req) {
  const reply = text.normalize('NFKC');
  const found = [...reply.matchAll(/(?<![\p{Script=Latin}\p{N}])([A-F])(?![\p{Script=Latin}\p{N}])(\s*[).:]|\s*$)?/gu)].map(
    (m) => ({ letter: m[1], mark: m[2]?.trim() ?? null }),
  );
  if (!found.length && /^[a-f](?:[^\p{L}\p{N}]+[a-f])*$/iu.test(reply)) {
    found.push(...reply.toUpperCase().match(/[A-F]/g).map((letter) => ({ letter, mark: null })));
  }
  return found.filter(({ letter }) => optionAt(letter, req) !== null);
}
// The option a reply picks. An option's own text comes first ("Vitamin C" may be an option, not the letter C); then
// the last letter marked as the answer ("C)", "C.", a final "C"), else the last letter ("A resposta é a C": that A
// is an article); else the option whose text the reply is closest to.
const optionOf = (text, req) => {
  const reply = clean(text);
  const named = reply.length > 1 ? exactChoice(reply, req.choices) : null;
  if (named !== null) return named;
  const letters = lettersIn(reply, req);
  const pick = letters.filter((l) => l.mark !== null).at(-1) ?? letters.at(-1);
  return pick ? optionAt(pick.letter, req) : matchChoice(reply, req.choices);
};
// Every option a multi-select reply picks. When letters come with ")" ("A) Vitamin C, B) Iron"), only those count.
const optionsOf = (text, req) => {
  const letters = lettersIn(clean(text), req);
  const labeled = letters.filter((l) => l.mark === ')');
  const picked = [...new Set((labeled.length ? labeled : letters).map((l) => optionAt(l.letter, req)))];
  return picked.length ? picked : null;
};

// `effort` is how long the model may think. `search` tasks use the model's built-in web search; `withoutSearch`
// names the task to use where it can't.
export const TASKS = {
  choice: {
    effort: 'low',
    system:
      `You answer Kahoot quiz questions. ${ANY_LANGUAGE} ` +
      'Reply with only the letter of the correct option (A, B, C, …), nothing else.',
    prompt: withOptions,
    parse: optionOf,
  },
  choiceSearch: {
    search: true,
    withoutSearch: 'choice',
    effort: 'low', // with search, higher effort mostly means longer browsing
    system:
      `You answer Kahoot quiz questions accurately. ${ANY_LANGUAGE} Search the web to check the facts. ` +
      'Finish with a last line "FINAL: <letter of the correct option>".',
    prompt: withOptions,
    parse: (text, req) => optionOf(finalLine(text), req),
  },
  multi: {
    effort: 'low',
    system:
      `You answer Kahoot multi-select quiz questions; more than one option can be correct. ${ANY_LANGUAGE} ` +
      'Reply with only the letters of all correct options, comma-separated, nothing else.',
    prompt: withOptions,
    parse: optionsOf,
  },
  // Asked during the question intro, before the options are on screen: there is time to think a bit more.
  open: {
    effort: 'medium',
    system:
      `You answer quiz questions. ${ANY_LANGUAGE} Reply with only the answer itself, as short as possible ` +
      '(a name, a number or a few words), in the language of the question. ' +
      'For a true/false statement reply True or False. No explanation.',
    prompt: (req) => req.question,
    parse: (text) => clean(text) || null,
  },
  // Accuracy mode's intro-time question: look the answer up on the web.
  research: {
    search: true,
    withoutSearch: 'open',
    effort: 'low',
    system:
      `You answer quiz questions accurately. ${ANY_LANGUAGE} Search the web to check the facts. ` +
      'Finish with a last line "FINAL: <answer>", the answer as short as possible (a name, a number or a few words) ' +
      'in the language of the question; True or False for a true/false statement.',
    prompt: (req) => req.question,
    parse: (text) => clean(finalLine(text)) || null,
  },
  text: {
    effort: 'low',
    system:
      `You answer Kahoot "type answer" questions. ${ANY_LANGUAGE} Reply with only the answer, ` +
      'at most 20 characters, in the language of the question. No explanation.',
    prompt: (req) => req.question,
    parse: (text) => clean(text).slice(0, 20).trim() || null,
  },
  // Screenshot of the host's screen, for games that don't show the question on players' devices.
  vision: {
    effort: 'low',
    system:
      'You see a screenshot that contains a Kahoot host screen with a question and colored answer tiles: ' +
      'red (triangle), blue (diamond), yellow (circle), green (square), sometimes teal or purple. ' +
      'Reply with only the color of the correct tile, one English word. ' +
      'If no question with answer tiles is visible, reply none.',
    prompt: () => 'Which tile is correct?',
    image: (req) => req.image, // base64 JPEG
    parse: (text) => text.toLowerCase().match(/\b(red|blue|yellow|green|teal|purple|none)\b/)?.[1] ?? null,
  },
};
