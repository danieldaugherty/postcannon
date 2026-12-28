// Shared by the editor and server so review and enforcement use the same rules.
export const labels = {
  format: 'Format', hook: 'Hook', angle: 'Angle', offer: 'Offer', beats: 'Script beats',
  shots: 'Shot list', imageBrief: 'Image brief', onScreen: 'On-screen text', alt: 'Alt text',
  cta: 'Call to action', copy: 'Publishable copy',
};
export const lists = ['beats', 'shots', 'onScreen'];
export const sections = {
  video: ['hook', 'beats', 'shots', 'onScreen', 'cta', 'copy'],
  image: ['imageBrief', 'onScreen', 'alt', 'cta', 'copy'],
  text: ['hook', 'copy', 'cta'],
};

export function completeFields(values) {
  return Object.fromEntries(Object.keys(labels).map(key => [key, values[key] ?? (lists.includes(key) ? [] : '')]));
}

export function differences(before, after) {
  return Object.keys(labels).filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
}

export function draftCopy(fields, concept) {
  if (fields.copy?.trim()) return fields.copy.trim();
  const opening = fields.hook || concept;
  return [...new Set([opening, fields.cta].filter(Boolean))].join('\n\n');
}

// Conservative review aid, not a fact checker. Match whole claims to the supplied
// evidence rather than treating a shared number as proof of a different outcome.
const measurable = /\d(?:[\d,.]*\s*(?:%|×|x\b|percent|times|minutes?|seconds?|days?|hours?|weeks?|months?|years?|customers?|users?|stars?|reviews?|sales|downloads?|dollars?))|[$€£]\s*\d|\b(?:save[sd]?|cuts?|reduces?|increases?|boosts?|over|more than|up to)\s+(?:by\s+)?\d/i;
const assertion = /\b(?:guarantee(?:d|s)?|proven|certified|clinically|scientifically|always|never|only one|best|fastest|safest|number one|most popular|doubles?|triples?|twice|outperforms?|risk.free|award.winning|rated|endorsed|trusted by|eliminates?|cures?|instant(?:ly)?|unlimited|faster than|better than)\b|#1\b/i;
const normalize = text => text.toLowerCase().replace(/[“”"]/g, '').replace(/\s+/g, ' ').replace(/[.!?]+$/, '').trim();

export function claimWarnings(fields, keys, brief, claims = []) {
  const support = [brief.evidence, brief.offer].filter(Boolean).map(normalize);
  const warnings = [];
  const seen = new Set();
  function check(field, text) {
    const phrase = normalize(text);
    if (!phrase || support.some(item => item.includes(phrase))) return;
    const id = field + ':' + phrase;
    if (seen.has(id)) return;
    seen.add(id);
    warnings.push({ field, text: text.trim() });
  }
  for (const field of keys) {
    if (field === 'format') continue;
    const text = lists.includes(field) ? fields[field].join('\n') : fields[field];
    for (const sentence of text.split(/\n+|(?<=[.!?])\s+/)) {
      if (measurable.test(sentence) || assertion.test(sentence)) check(field, sentence);
    }
    for (const claim of claims) {
      if (claim.field === field && normalize(text).includes(normalize(claim.text))) check(field, claim.text);
    }
  }
  return warnings;
}
