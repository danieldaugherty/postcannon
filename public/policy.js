// Shared by the browser, the HTTP boundary and the delivery worker.
// These are conservative PostCannon checks for organic publishing.
export const revision = '2026-12-26';
const sources = {
  instagram: ['https://www.facebook.com/help/instagram/616901995832907/',
    'https://about.fb.com/news/2024/04/metas-approach-to-labeling-ai-generated-content-and-manipulated-media/'],
  tiktok: ['https://support.tiktok.com/en/business-and-creator/creator-and-business-accounts/promoting-a-brand-product-or-service',
    'https://support.tiktok.com/en/using-tiktok/creating-videos/ai-generated-content'],
  x: ['https://help.x.com/en/rules-and-policies/paid-partnerships-policy','https://help.x.com/en/rules-and-policies/authenticity'],
  reddit: ['https://support.reddithelp.com/hc/en-us/articles/28012014962580-How-do-I-keep-spam-out-of-my-community',
    'https://support.reddithelp.com/hc/en-us/articles/41180423371156-Manipulated-Content-and-Misleading-Behavior'],
  bluesky: ['https://support.bsky.social/about/support/community-guidelines'],
};
const ad = /^(?:#ad|ad|advertisement|#sponsored|sponsored(?: by)?|paid partnership with)(?=$|[\s:.,!—–-])/i;
const own = /^(?:#promo|promo|promotion|our (?:product|service)|my (?:product|service))(?=$|[\s:.,!—–-])/i;
const synthetic = /^(?:\[AI[- ](?:generated|edited)\]|AI[- ](?:generated|edited)|#aigenerated)(?=$|[\s:.,!—–-])/i;
const clean = text => String(text ?? '').normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g,'').trim();
const restrictedX = /\b(?:vodka|beer|wine|whisk(?:e)?y|alcohol|dating apps?|cbd|vapes?|tobacco|nicotine|cigarettes?|dietary supplements?|weight loss|firearms?|ammunition|prescription drugs?)\b/i;

// An export may have no transcript of its own. Check its source too.
export function policyAsset(assets, asset) {
  const source = asset?.sourceId && assets?.[asset.sourceId];
  if (!source?.transcript?.text) return asset;
  return {...asset, transcript:{
    text:[asset.transcript?.text, source.transcript.text].filter(Boolean).join(' '),
    updatedAt:[asset.transcript?.updatedAt, source.transcript.updatedAt].join('/'),
  }};
}

export function checkPolicy(target, policy, asset) {
  const { network, subreddit } = target;
  const { promotion, ai, reviewed } = policy ?? {};
  const errors = [], steps = [], links = [...sources[network]];
  const reddit = network === 'reddit';
  const field = reddit ? 'redditTitle' : 'caption';
  const text = clean(target[field]);
  const copy = [text, reddit && target.caption, target.alt, asset?.transcript?.text].filter(Boolean).map(clean).join(' ');
  const partner = promotion === 'partner';
  const commercial = partner || promotion === 'own';
  const generated = ['text','art','realistic'].includes(ai);
  const media = ai === 'art' || ai === 'realistic';
  const prefix = [];
  if (!['none','own','partner','placement'].includes(promotion) ||
      !['none','text','art','realistic','deceptive'].includes(ai)) {
    errors.push('Choose promotion and AI use.');
  }
  if (promotion === 'placement') errors.push('Paid placement requires a separate ad review. Use the platform’s ads manager.');
  if (ai === 'deceptive') errors.push('Remove deceptive scenes, fake endorsements or unauthorized likenesses before posting.');
  if (commercial) {
    if (!ad.test(text) && !(promotion === 'own' && own.test(text))) prefix.push(partner ? '#ad' : 'Promo:');
    if (network === 'tiktok') steps.push('Turn on Content disclosure → ' + (partner ? 'Branded content (Paid partnership).' : 'Your brand (Promotional content).'));
    if (network === 'tiktok' && asset?.type?.startsWith('video/')) {
      steps.push('Use the Commercial Music Library or verify commercial rights to the audio.');
    }
    if (network === 'x' && partner) {
      steps.push('Enable Paid Partnership in Content Disclosure and check industry and country restrictions.');
      if (restrictedX.test(copy)) errors.push('Possible prohibited X partnership category. Remove the promotion or exclude X.');
    }
    if (network === 'instagram' && partner) steps.push('Add the Paid partnership label and tag the brand before sharing.');
    if (partner && asset) steps.push('Disclose the relationship visibly in the media. For video, include spoken disclosure where appropriate.');
    if (partner) links.push('https://www.ftc.gov/node/60343');
  }
  if (generated) {
    const remaining = text.replace(ad,'').replace(own,'').replace(/^[\s:.,!—–-]+/,'');
    if ((reddit || ai === 'realistic') && !synthetic.test(remaining)) prefix.push('AI-generated:');
    if (media && network === 'tiktok') steps.push('Use the AI-generated content label. Exclude synthetic minors and fabricated public figure endorsements.');
    if (media && network === 'instagram') steps.push('Use the AI disclosure control for synthetic media. Check the label before sharing.');
    if (ai === 'realistic') steps.push('Verify consent and make clear what is synthetic. Avoid misleading depictions of real people or events.');
  }
  if (prefix.length) errors.push('Start the ' + (reddit ? 'Reddit title' : 'caption') + ' with a clear disclosure.');
  if (network === 'instagram' && target.delivery !== 'dia' && (partner || media)) {
    errors.push('This Instagram adapter cannot apply native labels. Choose Use Dia in Accounts or exclude Instagram.');
  }
  if (reddit) {
    steps.push('Check this community’s promotion, AI and flair rules before posting.');
    if (/^[a-z0-9_]{2,21}$/i.test(subreddit)) links.unshift('https://www.reddit.com/r/' + subreddit + '/about/rules/');
  }
  if (promotion === 'none' && /^(?:#ad|#sponsored|paid partnership with|sponsored by)\b/i.test(text)) {
    errors.push('The disclosure conflicts with No promotion. Check the relationship or correct the copy.');
  }
  if (ai === 'none' && synthetic.test(text.replace(ad,'').replace(own,'').trim())) {
    errors.push('The AI label conflicts with your selection. Check AI use or correct the copy.');
  }
  if (promotion === 'none' && /(?:#(?:ad|sponsored|affiliate)\b|\b(?:paid partnership|sponsored by|affiliate links?|gifted by|use (?:my )?(?:promo )?code|buy now|shop now|free trial|sign up today)\b)/i.test(copy)) {
    steps.push('Commercial language detected. Check whether this promotes your business or a partner.');
  }
  if (ai === 'none' && /\b(?:ai[- ]generated|deepfake|voice clone|synthetic voice)\b/i.test(copy)) {
    steps.push('AI language detected. Check whether any generated content appears in the post.');
  }
  if (/\b(?:guaranteed?|risk[- ]free|clinically proven|cures?|double your|100% effective|no side effects|earn \$|[0-9]+x (?:faster|returns))\b/i.test(copy)) {
    steps.push('Verify the evidence for the claim and remove unsupported promises.');
  }
  if (commercial && /\b(?:crypto|casino|gambling|betting|loans?|political|election|alcohol|tobacco|supplements?|medication|weapons?)\b/i.test(copy)) {
    steps.push('Check restricted categories, age limits and local eligibility before promoting this offer.');
  }
  const needsReview = commercial || generated || steps.length > 0;
  const issue = errors[0] || (needsReview && reviewed !== true ? 'Confirm the disclosure and rights checks.' : '');
  return { issue, errors, steps, links, needsReview, field, prefix:prefix.join(' ') };
}

export function deliveryIssue(target, asset) {
  if (target.policy?.revision !== revision) return 'Disclosure review missing or outdated. Cancel and requeue from Compose.';
  return checkPolicy(target, target.policy, asset).issue;
}

export function approvePolicy(target, policy, asset) {
  const result = checkPolicy(target, policy, asset);
  if (result.issue) throw Object.assign(new Error(target.network + ' · ' + result.issue), {status:400});
  target.policy = { promotion:policy.promotion, ai:policy.ai, reviewed:policy.reviewed === true,
    revision, checkedAt:new Date().toISOString(), steps:result.steps };
}

// An acknowledgement belongs to the current edit session. Only classification
// fields have names, so reopening a draft always requires a fresh review.
export function mountPolicy(root, api, apply) {
  root.classList.add('policy');
  root.innerHTML = `
    <h3>Ads & AI</h3>
    <div class="policy-fields">
      <label>Promotion<select name="promotion">
        <option value="">Choose…</option><option value="none">No promotion</option>
        <option value="own">My brand</option><option value="partner">Paid, gifted or affiliate</option>
        <option value="placement">Paid ad placement</option>
      </select></label>
      <label>AI use<select name="ai">
        <option value="">Choose…</option><option value="none">None or minor edits</option>
        <option value="text">Generated text only</option><option value="art">Stylized media</option>
        <option value="realistic">Realistic image, voice or video</option>
        <option value="deceptive">Fake endorsement or unauthorized likeness</option>
      </select></label>
    </div>
    <small>Choose the highest level used. Check media, music and likeness rights yourself. PostCannon checks text and your answers locally.</small>
    <div class="policy-results" aria-live="polite"></div>
    <small class="error policy-error" role="status" hidden></small>
    <label class="policy-ack" hidden><input type="checkbox">I checked rights, claims and community rules. I’ll apply the listed labels before sharing.</label>`;
  const [promotion, ai] = root.querySelectorAll('select');
  const box = root.querySelector('input');
  const results = root.querySelector('.policy-results');
  const error = root.querySelector('.policy-error');
  const read = () => ({promotion:promotion.value, ai:ai.value, reviewed:box.checked});
  let previous, valid, failed = false;
  function reset(policy) {
    promotion.value = policy?.promotion ?? '';
    ai.value = policy?.ai ?? '';
    previous = undefined;
    failed = false;
    box.checked = false;
  }
  function render(items) {
    const key = JSON.stringify([promotion.value,ai.value,items.map(({target,asset,label})=>[
      target.network,target.delivery,target.subreddit,target.redditTitle,target.flair,target.caption,target.alt,
      target.coverId,asset?.id,asset?.name,asset?.transcript?.updatedAt,label])]);
    if (key !== previous) box.checked = false;
    const policy = read();
    const complete = !!(policy.promotion && policy.ai);
    const blocks = [];
    const shown = new Set();
    let review = false, errors = false;
    valid = complete && items.length > 0;
    for (const {target,asset,label} of items) {
      const report = checkPolicy(target, policy, asset);
      if (report.issue) valid = false;
      review ||= report.needsReview;
      errors ||= report.errors.length > 0;
      if (!complete || previous === key) continue;
      const group = JSON.stringify([target.network, report.steps, report.links]);
      if (!report.errors.length && shown.has(group)) continue;
      if (!report.errors.length) shown.add(group);
      const block = api.element('div', '', 'policy-item');
      block.append(api.element('strong', [report.errors.length && label,api.names[target.network]].filter(Boolean).join(' · ')));
      for (const error of report.errors) block.append(api.element('p',error,'error'));
      if (report.prefix && apply) {
        const button = api.element('button','Add “' + report.prefix + '”');
        button.type = 'button';
        button.onclick = () => {
          const value = target[report.field] || '';
          const start = report.prefix.startsWith('AI-') && value.match(/^(?:#ad|#promo|#sponsored|ad:|promo:)(?=\s|$)/i);
          const next = start ? start[0] + ' ' + report.prefix + ' ' + value.slice(start[0].length).replace(/^[\s:.,!—–-]+/,'')
            : (report.prefix.startsWith('AI-') && (ad.test(value) || own.test(value)) ? '#ad ' : '') +
              report.prefix + ' ' + value;
          apply(target,report.field,next);
        };
        block.append(button);
      }
      for (const step of report.steps) block.append(api.element('p',step));
      if (!report.steps.length && !report.errors.length && !report.needsReview) continue;
      for (const url of report.links) {
        const link = api.element('a', url.includes('/about/rules/') ? 'Community rules' : url.includes('ftc.gov') ? 'FTC guidance'
          : url===sources[target.network][1] ? 'AI policy' : 'Platform rules');
        Object.assign(link,{href:url,target:'_blank',rel:'noopener noreferrer'});
        block.append(link);
      }
      blocks.push(block);
    }
    box.parentElement.hidden = !complete || !review;
    error.hidden = !failed || valid;
    error.textContent = error.hidden ? '' : !complete ? 'Choose promotion and AI use.' :
      errors ? 'Resolve the disclosure issues above.' : 'Check the disclosures and confirm your review.';
    if (previous !== key) results.replaceChildren(...blocks);
    previous = key;
    return valid;
  }
  function confirm(items) {
    failed = true;
    if (render(items)) return true;
    root.scrollIntoView({block:'center'});
    return false;
  }
  box.addEventListener('change',()=>{ if (box.checked) error.hidden = true; });
  return { reset, render, confirm, read, box };
}
