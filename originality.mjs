import { buildMemory } from './memory.mjs';

// Similarity measures overlap. It isn't a calibrated probability.
const reviewAt = 0.38;
const suppressAt = 0.63;

// Editorial labels, format changes and calls to action don't make a new pitch.
const ignored = new Set(`
  a an and are as at be been being but by can could do does doing did for from had has have
  he her here his how i if in into is it its just let like may me my of on or our out over
  she should so than that the their them then there these they this those through to too
  up us was we were what when where which who why will with would you your
  about all another any each every even ever get gets getting go going got make makes making
  more need new now only own same still take takes taking turn turns turning use uses using
  ad ads advert advertisement campaign carousel clip demo format image photo picture reel
  scene shot show shows showing storyboard text video visual watch featuring introduce
`.trim().split(/\s+/));

function literal(value) {
  return typeof value === 'string' ? value.normalize('NFKC').toLowerCase()
    .replace(/[’']/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() : '';
}

function stem(word) {
  if (word.length > 4 && word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.length > 3 && !word.endsWith('ss')) word = word.replace(/s$/, '');
  if (word.length > 5) word = word.replace(/(ing|ed)$/, '').replace(/([b-dgmnprt])\1$/, '$1');
  return word.length > 4 ? word.replace(/e$/, '') : word;
}

// Small, deterministic vocabulary for common paraphrases. A shared word alone
// is never enough evidence to drop a pitch.
const aliases = new Map();
for (const group of [
  '1 one single', '2 two', '3 three', '4 four', '5 five', '6 six', '7 seven', '10 ten',
  '30 thirty', '60 sixty', 'minute min', 'hour hr', 'week weekly', 'day daily', 'month monthly',
  'fast faster quick quicker quickly soon sooner rapid rapidly speed speedy instant instantly immediate immediately',
  'easy easier easily simple simply simplify effortless', 'save reclaim recover regain spare',
  'cut reduce reduction lower shrink decrease fewer less slash', 'stop avoid prevent eliminate end ditch skip quit',
  'lose lost losing waste wasting', 'manual manually hand', 'automate automatic automatically autopilot automation',
  'price cost spend spending expensive', 'cash money', 'free complimentary',
  'client customer buyer shopper', 'business company', 'team staff employee', 'owner founder entrepreneur',
  'busy hectic', 'problem pain struggle frustration hassle', 'wait delay', 'forget forgot forgotten miss',
  'mistake error', 'find locate discover', 'search hunt look', 'build create produce generate',
  'organize organise sort', 'track monitor manage', 'start begin', 'change switch replace',
  'schedule scheduling plan calendar', 'appointment booking reservation meeting', 'book reserve',
  'publish post share posting content update', 'platform channel network', 'copy caption', 'reuse repurpose recycle',
  'record film shoot footage recording', 'write draft compose', 'edit editing', 'approval review approve',
  'inbox email mail', 'chase chasing followup pursue', 'remind reminder nudge alert notification',
  'invoice bill billing', 'late overdue unpaid outstanding', 'pay paid payment collect collection',
  'phone mobile smartphone', 'scan snap capture photograph', 'expense expenditure purchase',
  'log enter recordkeeping entry type typing', 'click tap', 'hot warm heat', 'cold cool chilled',
  'deliver delivery ship shipping', 'grow increase boost raise', 'sale revenue sell', 'trust confidence',
]) {
  const words = group.split(' ');
  for (const word of words) aliases.set(stem(word), words[0]);
}

function tokens(value) {
  const words = literal(value)
    .replace(/\bfollow(?:ing|s|ed)? up\b/g, 'followup')
    .replace(/\bsocial media\b/g, 'social')
    .replace(/\bfree up\b/g, 'save')
    .replace(/\b(?:no more|say goodbye to|put an end to|never)\b/g, 'stop')
    .replace(/\b(?:7|seven) days\b/g, 'week')
    .replace(/\b(?:30|thirty) days\b/g, 'month')
    .replace(/\bhalf (?:a |one )?minute\b/g, '30 seconds')
    .replace(/\b(?:in seconds|in an instant|right away)\b/g, 'instantly')
    .replace(/\b(?:by hand|manual data entry)\b/g, 'manual')
    .replace(/\b(?:at once|(?:one|single) (?:go|time|session|sitting)|once)\b/g, 'one')
    .replace(/\b(?:around the clock|24 7)\b/g, 'always')
    .split(' ');
  return words.filter(word => word && !ignored.has(word)).map(word => {
    const root = stem(word);
    return aliases.get(root) ?? root;
  });
}

function passagesFor(text) {
  const parts = text.split(/(?<=[.!?])\s+|\n+/).flatMap(sentence => {
    const words = sentence.split(/\s+/);
    if (words.length <= 30) return [sentence];
    const fragments = [];
    for (let i = 0; i < words.length; i += 15) fragments.push(words.slice(i, i + 30).join(' '));
    return fragments;
  });
  return parts.map((part, i) => {
    const excerpt = [part, parts[i + 1]].filter(Boolean).join(' ');
    return { words: new Set(tokens(excerpt)), excerpt };
  }).filter(part => part.words.size >= 4);
}

function profile(item) {
  const hook = literal(item.hook);
  const premise = literal(item.premise || item.angle);
  const problem = literal(item.problem || item.insight);
  const payoff = literal(item.payoff);
  const structured = Boolean(hook || premise || problem || payoff);
  const copy = item.text || item.caption || item.execution || '';
  const execution = literal(item.execution);
  const lines = structured ? [] : copy.split(/\n+/).map(literal).filter(Boolean);
  const lead = [hook, premise, literal(item.angle)].join(' ');
  const core = [lead, problem, payoff].join(' ');
  const parts = [premise, hook, problem, payoff, item.angle].map(value => new Set(tokens(value)));
  const words = tokens(structured ? core : copy || item.title);
  const all = new Set(words);
  const focus = structured ? new Set(tokens(lead)) : all;
  // Include overlapping passages so a pitch in a long transcript is not
  // diluted by all the unrelated words in the rest of the recording.
  const passages = !structured && words.length > 16 ? passagesFor(copy) : [];
  return {
    item, structured, parts, focus, all, passages, lines,
    signature: structured ? [hook, premise, problem, payoff].join('|') : literal(copy),
    hook, premise, copy: literal(copy), execution, executionWords: new Set(tokens(execution)),
  };
}

function overlap(a, b, background) {
  if (!a.size || !b.size) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const word of small) {
    if (large.has(word)) shared += background.has(word) ? 0.25 : 1;
  }
  // Reward containment of a shorter paraphrase while discounting short,
  // generic phrases and repeated product or audience terms.
  if (!shared) return 0;
  let left = small.size;
  let right = large.size;
  for (const word of background) {
    if (small.has(word)) left -= 0.75;
    if (large.has(word)) right -= 0.75;
  }
  return shared / (Math.min(left, right) * 0.8 + Math.max(left, right) * 0.2) * Math.min(1, shared / 2);
}

function compare(a, b, background) {
  if (a.signature && a.signature === b.signature) return { score: 1 };
  // A different title or premise cannot make copied body text original.
  // Match normalized multiline captions and passages in transcripts too.
  if (a.execution && (a.execution === b.copy ||
      ((a.execution.length >= 40 || a.executionWords.size >= 5) &&
       (' ' + (b.execution || b.copy) + ' ').includes(' ' + a.execution + ' ')))) {
    return { score: 1, excerpt: b.item.execution || a.item.execution };
  }
  // A specific premise can recur under a wholly different hook. A short
  // shared category such as "save time" still needs corroborating evidence.
  if (a.item.premise && b.item.premise && a.premise === b.premise &&
      [...a.parts[0]].filter(word => !background.has(word)).length >= 3) {
    return { score: 0.95 };
  }
  if (!b.structured && (
    (a.copy && b.lines.includes(a.copy)) ||
    (a.hook && b.lines.includes(a.hook)) ||
    (a.premise && b.lines.includes(a.premise))
  )) return { score: 1 };

  const similarity = (left, right) => overlap(left, right, background);
  if (!a.structured || !b.structured) {
    const [pitch, archive] = b.structured ? [b, a] : [a, b];
    let best = 0;
    let excerpt;
    for (const { words: passage, excerpt: section } of [{ words: archive.all }, ...archive.passages]) {
      const overall = similarity(pitch.all, passage);
      const focus = similarity(pitch.focus, passage);
      const specific = Math.max(similarity(pitch.parts[0], passage), similarity(pitch.parts[1], passage));
      const body = pitch.executionWords.size >= 5 ? similarity(pitch.executionWords, passage) : 0;
      const score = Math.max(overall, focus * 0.8 + overall * 0.2, specific * 0.75 + overall * 0.25, body * 0.9);
      if (score > best) {
        best = score;
        if (archive === b) excerpt = section;
      }
    }
    return { score: Math.min(0.99, best), excerpt };
  }

  const [premise, hook, problem, payoff, angle] = a.parts.map((part, i) => similarity(part, b.parts[i]));
  const lead = similarity(a.focus, b.focus);
  const overall = similarity(a.all, b.all);
  if (Math.min(a.executionWords.size, b.executionWords.size) >= 5) {
    const body = similarity(a.executionWords, b.executionWords);
    if (body >= 0.8) return { score: body * 0.95, excerpt: b.item.execution };
  }
  // The same audience pain or benefit frequently belongs to every pitch
  // in a brief. Require evidence from the approach or hook as well.
  const approach = Math.max(lead, premise * 0.85, hook * 0.8);
  const supporting = (problem + payoff) / 2;
  const score = Math.max(
    0.6 * approach + 0.4 * overall,
    0.6 * approach + 0.2 * supporting + 0.2 * overall,
    0.55 * premise + 0.45 * hook,
  );
  // Similar subject matter with a different hook and mechanism needs review
  // even when every word of the brief's pain point and benefit is reused.
  if (approach < 0.23) return { score: score * 0.55 };
  const changedAngle = a.parts[4].size && b.parts[4].size && angle < 0.2 && hook < 0.2 && premise < 0.8;
  return { score: Math.min(changedAngle ? suppressAt - 0.01 : 0.99, score) };
}

function example({ item, score, excerpt }) {
  const { id, source, title, text, hook, premise, angle, url, links = [] } = item;
  return {
    id, source, title: title || 'Untitled', url, links,
    text: (excerpt || text || [hook, premise || angle].filter(Boolean).join(' ')).slice(0, 350),
    score,
  };
}

// A pure, ordered pass. Callers provide extra candidates for replacements
// and take as many accepted ideas as requested, reporting any shortfall.
export function screenIdeas(state, candidates) {
  const history = buildMemory(state).map(profile);
  const backgrounds = new Map((state.creative?.briefs ?? []).map(brief => [
    brief.id, new Set([...tokens(brief.product).slice(0, 4), ...tokens(brief.audience).slice(0, 4)]),
  ]));
  const accepted = [];
  const suppressed = [];
  for (const [index, candidate] of candidates.entries()) {
    const current = profile({ ...candidate, id: candidate.id ?? `candidate:${index}`, source: 'candidate' });
    const background = backgrounds.get(candidate.briefId) ?? new Set();
    const closest = [];
    let score = 0;
    for (const prior of history) {
      const comparison = compare(current, prior, background);
      const value = Math.round(comparison.score * 100) / 100;
      score = Math.max(score, value);
      if (value < reviewAt) continue;
      closest.push({ item: prior.item, score: value, excerpt: comparison.excerpt });
      closest.sort((a, b) => b.score - a.score);
      if (closest.length > 3) closest.pop();
    }
    const status = score === 1 ? 'duplicate' : score >= suppressAt ? 'similar' : score >= reviewAt ? 'uncertain' : 'fresh';
    const originality = { status, score, matches: closest.map(example) };
    const screened = { ...candidate, originality };
    if (status === 'duplicate' || status === 'similar') suppressed.push(screened);
    else {
      accepted.push(screened);
      history.push(current);
    }
  }
  return { accepted, suppressed };
}
