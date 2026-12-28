import assert from 'node:assert/strict';
import test from 'node:test';
import { screenIdeas } from '../originality.mjs';

const campaign = { id: 'b', product: 'Acme invoice software', audience: 'Freelancers' };
const oldAd = 'Stop chasing overdue invoices. Acme sends automatic payment reminders so you get paid faster.';
const oldIdea = {
  id: 'a', briefId: 'b', title: 'Zero chasing', format: 'text', hook: 'Stop chasing overdue invoices.',
  premise: 'Send automatic payment reminders to clients', angle: 'Automatic reminders for late invoices',
  problem: 'Freelancers spend hours following up on unpaid invoices',
  payoff: 'Get paid faster without awkward emails', cta: 'Try free',
};
const reworded = {
  id: 'b', briefId: 'b', title: 'Faster deposits', hook: 'Still following up on unpaid bills?', format: 'video',
  premise: 'Automate invoice nudges to customers', angle: 'Payment follow-ups on autopilot',
  problem: 'Freelancers waste time chasing late payments',
  payoff: 'Collect money sooner without uncomfortable messages', cta: 'See how',
};
const distinct = {
  ...oldIdea, id: 'c', title: 'Year-end close', hook: 'Ready for tax season?',
  premise: 'Export a year of invoices for your accountant', angle: 'One click tax report',
  payoff: 'Filing taxes takes minutes',
};
const related = {
  ...oldIdea, id: 'd', title: 'Payment risk', hook: 'Which clients are your riskiest?',
  premise: 'Rank clients by their historical payment delays', angle: 'Late invoice risk report',
};
const fromIdeas = (...ideas) => ({ creative: { briefs: [campaign], ideas } });
function published(caption) {
  return { posts: [{ id: 'p', title: 'Prior campaign', targets: [
    { status: 'published', network: 'x', url: 'https://x.example/p', caption },
    { status: 'published', network: 'bluesky', url: 'https://b.example/p', caption },
  ] }] };
}

test('an old ad is suppressed when repeated verbatim or reworded for video', () => {
  const state = published(oldAd);
  const { suppressed, accepted } = screenIdeas(state, [
    { id: 'copy', hook: oldAd.toUpperCase(), format: 'image' }, reworded, distinct,
  ]);
  assert.deepEqual(suppressed.map(x => x.originality.status), ['duplicate', 'similar']);
  assert.deepEqual(accepted.map(x => x.id), ['c']);
  assert.equal(accepted[0].originality.status, 'fresh');
  assert.deepEqual(suppressed[1].originality.matches[0].links, ['https://x.example/p', 'https://b.example/p']);
});

test('copied execution cannot hide behind an unrelated hook and premise', () => {
  const changed = { ...distinct, execution: oldAd, format: 'video' };
  const clean = { ...distinct, execution: 'Show an accountant filing a year of receipts in a tax folder.' };
  for (const state of [
    published(oldAd),
    published(oldAd.replace('. ', '.\n')),
    fromIdeas({ ...oldIdea, status: 'rejected', execution: oldAd }),
    { assets: { clip: { transcript: 'Welcome to this episode. ' + oldAd + ' Thanks for watching.' } } },
  ]) {
    const { suppressed, accepted } = screenIdeas(state, [changed, clean]);
    assert.deepEqual(suppressed.map(x => x.execution), [oldAd]);
    assert.equal(suppressed[0].originality.status, 'duplicate');
    assert.deepEqual(accepted.map(x => x.execution), [clean.execution]);
  }
  const batch = screenIdeas(fromIdeas(), [{ ...oldIdea, execution: oldAd }, changed]);
  assert.deepEqual(batch.suppressed.map(x => x.id), [changed.id]);
});

test('a new title, execution, CTA, format or explanation of freshness does not reset a pitch', () => {
  const variant = { ...oldIdea, id: 'v', title: 'New', format: 'video', hook: 'STOP chasing overdue invoices!',
    cta: 'Subscribe', execution: 'A time lapse', freshness: 'A completely different pitch' };
  const { accepted, suppressed } = screenIdeas(fromIdeas(oldIdea), [variant]);
  assert.equal(accepted.length, 0);
  assert.equal(suppressed[0].originality.status, 'duplicate');
  assert.equal(suppressed[0].originality.score, 1);
});

test('a paraphrase of a rejected idea stays suppressed even when switching campaigns', () => {
  const state = fromIdeas({ ...oldIdea, status: 'rejected', feedback: 'Retire this pitch', briefId: 'archived' });
  const { suppressed } = screenIdeas(state, [reworded]);
  assert.equal(suppressed[0].originality.status, 'similar');
  assert.equal(suppressed[0].originality.matches[0].source, 'rejected');
  assert.equal(suppressed[0].originality.matches[0].id, 'idea:a');
});

test('sibling repeats are replaced from the ordered pool without changing the inputs', () => {
  const state = fromIdeas();
  const pool = [oldIdea, reworded, { ...oldIdea, id: 'video', format: 'video' }, distinct];
  const before = structuredClone({ state, pool });
  const { accepted, suppressed } = screenIdeas(state, pool);
  assert.deepEqual(accepted.map(x => x.id), ['a', 'c']);
  assert.deepEqual(suppressed.map(x => x.id), ['b', 'video']);
  assert.equal(suppressed[0].originality.matches[0].source, 'candidate');
  assert.equal(suppressed[0].originality.matches[0].id, 'a');
  assert.deepEqual({ state, pool }, before);
});

test('shared audience, product, problem, CTA and benefit alone do not suppress a different approach', () => {
  const early = { ...oldIdea, id: 'e', hook: 'Can 2% get you paid today?',
    premise: 'Discounts for early payment', angle: 'Discounts for early payment' };
  const { accepted } = screenIdeas(fromIdeas(oldIdea), [early]);
  assert.equal(accepted[0].originality.status, 'fresh');
  assert.deepEqual(accepted[0].originality.matches, []);
});

test('uncertain pitches stay reviewable with the closest linked examples first', () => {
  const state = { ...fromIdeas(oldIdea, distinct), ...published(oldAd) };
  const { accepted } = screenIdeas(state, [related]);
  const { status, matches } = accepted[0].originality;
  assert.equal(status, 'uncertain');
  assert.deepEqual(matches.map(x => x.source), ['idea', 'published']);
  assert.ok(matches[0].score > matches[1].score);
  assert.equal(matches[1].url, 'https://x.example/p');
  assert.equal(matches[1].text, oldAd);
});

test('common paraphrases across formats, including time units and changed wording', () => {
  for (const [caption, hook, premise] of [
    ['Schedule a week of posts in ten minutes', 'Plan seven days of content in 10 minutes', 'Batch a full week of social posts in ten minutes'],
    ['Turn one video into a week of social posts', 'One clip, seven days of content', 'Repurpose a single recording into seven social updates'],
    ['Publish to five networks with a single click', 'One tap. Five platforms.', 'Post across all your social channels at once'],
    ['Never miss a meeting again. Get automatic calendar alerts.', 'Forgot another appointment?', 'Scheduled reminders before every meeting'],
    ['Stop losing hours to manual data entry. Scan receipts with your phone and track expenses instantly.',
      'Quit wasting time typing in expenses', 'Snap a receipt on your mobile to log a purchase in seconds.'],
  ]) {
    const { suppressed } = screenIdeas(published(caption), [{ hook, premise, format: 'image' }]);
    assert.equal(suppressed.length, 1, caption);
  }
});

test('imported posts, queued variants, drafts and transcripts all contribute evidence', () => {
  for (const [source, state] of [
    ['imported', { memoryImports: [{ id: 'import:1', text: oldAd, targets: [] }] }],
    ['queued', { posts: [{ id: 'q', targets: [{ status: 'scheduled', caption: oldAd }] }] }],
    ['draft', { drafts: [{ id: 'd', fields: [['x-caption', oldAd]] }] }],
    ['transcript', { assets: { clip: { transcript: 'Welcome back to the series. '.repeat(60) + oldAd } } }],
  ]) {
    const { suppressed } = screenIdeas(state, [reworded]);
    assert.equal(suppressed[0]?.originality.matches[0].source, source);
  }
});

test('batch scheduling paraphrase is blocked while a team approval pitch remains available', () => {
  const scheduling = {
    id: 'schedule', hook: 'A week of posts before your coffee cools', angle: 'Batch scheduling',
    premise: 'Schedule all social media posts in one sitting',
    problem: 'Creators waste time switching apps', payoff: 'Free up hours each week',
  };
  const paraphrase = {
    id: 'rewrite', hook: 'Seven days of content in one session', angle: 'One click scheduling',
    premise: 'Plan your posts for the week in one go',
    problem: 'Creators lose time jumping between platforms', payoff: 'Save hours every week',
  };
  const approval = {
    ...scheduling, id: 'approve', hook: 'No more juggling accounts', angle: 'Managing approvals',
    premise: 'Approve scheduled social media posts as a team',
  };
  const { accepted, suppressed } = screenIdeas(fromIdeas(scheduling), [paraphrase, approval]);
  assert.deepEqual(suppressed.map(x => x.id), ['rewrite']);
  assert.deepEqual(accepted.map(x => x.id), ['approve']);
});

test('a rejected premise cannot return under a new hook and payoff, but broad goals can recur', () => {
  const rejected = { ...oldIdea, status: 'rejected' };
  const variant = { ...distinct, premise: oldIdea.premise, problem: 'Tax filing takes weeks' };
  const { suppressed } = screenIdeas(fromIdeas(rejected), [variant]);
  assert.equal(suppressed[0].originality.matches[0].source, 'rejected');
  const generic = { ...rejected, premise: 'Save time' };
  const { accepted } = screenIdeas(fromIdeas(generic), [{ ...variant, premise: 'Save time' }]);
  assert.equal(accepted[0].id, variant.id);
});
