const day=86400000;
const units = {hour:3600000, day, week:7*day, month:31*day, year:366*day};
const numbers = {once:1,one:1,a:1,an:1,twice:2,two:2,three:3,four:4,five:5,seven:7,ten:10,thirty:30,sixty:60};
const number = word => numbers[word] || Number(word);
const commercial = /\b(?:self[ -]?(?:promo(?:tion|ting|te|s|tional)?|advertising)|promo(?:tion(?:al)?s?|ting|te|s)?|advertis(?:ing|ements?|e)|affiliate links?|plug(?:ging)?|solicitation|marketing|shilling|ads?)\b/;
const ban = /\b(?:no|never|ban(?:ned)?|prohibit(?:ed)?|forbidden|not (?:allowed|permitted|welcome|accepted|tolerated|allow|permit)|disallowed|not allow|do not|don't|will be removed|against the rules)\b/;
const ai = /\b(?:ai(?:[ -]generated)?|generative ai|chatgpt|llm[s]?)\b/;
const limit = /\b(once|twice|one|two|three|four|five|\d+)\s*(?:(?:self[ -]?)?(?:promo(?:tional)?\s+)?(?:posts?|promotions?|times?|submissions?|links?)\s*)?(?:in(?: any)?|every|per|each|a|\/)\s*(?:(\d+|one|two|three|four|seven|ten|thirty|sixty|a|an)\s*[- ]?\s*)?(hour|day|week|month|year)s?\b/g;

// Examine individual clauses so a ban on unrelated topics is not a promo ban.
// Parse only restrictions. Absence of a match never grants permission.
export function interpret(documents) {
  const findings = new Set();
  const limits = [];
  const evidence = new Set();
  for (const {source, title='', text=''} of documents) {
    const normalize = value => value.normalize('NFKC').toLowerCase().replace(/[‐‑–—]/g,'-')
      .replace(/’/g,"'").replace(/[*_~]/g,'').replace(/[ \t]+/g,' ');
    const heading = normalize(title);
    const promoTopic = commercial.test(heading);
    const aiTopic = ai.test(heading);
    let inPromotion = promoTopic;
    for (const clause of (heading+'\n'+normalize(text)).split(/[\n.!?;]+/)) {
      const line=clause.trim();
      if (!line) continue;
      const note = flag => { findings.add(flag); evidence.add(source); };
      const topical = commercial.test(line);
      if ((ai.test(line) || (aiTopic && !topical)) && ban.test(line) && !/no (?:undisclosed|unlabeled)/.test(line)) note('aiBan');
      const relevant = topical || inPromotion;
      inPromotion = topical || promoTopic;
      if (!relevant) continue;
      if (/\b(?:megathread|mega thread|weekly thread|monthly thread|designated thread|pinned thread|stickied thread|promo thread|daily thread)\b/.test(line)
          && /only|except|limit|restrict|outside|must|use |belongs? in|keep |instead|confined/.test(line)) note('thread');
      if (/\b(?:permission|pre-?approval|approval|modmail|approved by|ask (?:the )?mods)\b/.test(line)) note('approval');
      if (/\d+\s*%|\b\d+\s*:\s*\d+\b/.test(line)) note('ratio');
      if (topical && ban.test(line) && !/no more than|no (?:excessive|repeated|undisclosed)|not banned|not prohibited|no ban|no restrictions|no limit|no rule against/.test(line)) note('ban');
      if (relevant && /^(?:is |are )?(?:not allowed|prohibited|forbidden|banned)$/.test(line.trim())) note('ban');
      for (const m of line.matchAll(limit)) {
        const count=number(m[1]), span=number(m[2]||'1')*units[m[3]];
        if (count>0 && count<=1000 && span>0 && span<=3660*day) {
          limits.push({count,span}); evidence.add(source);
        }
      }
      if (topical) note('mentioned');
    }
  }
  return {flags:[...findings], limits:[...new Map(limits.map(l=>[l.count+'/'+l.span,l])).values()], sources:[...evidence].slice(0,16)};
}


export function isPromotion(target,policy) {
  if (['own','partner','placement'].includes(policy?.promotion)) return true;
  const copy=[target.redditTitle,target.caption].join(' ').normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g,'');
  return /(?:^|\s)(?:#ad\b|#promo\b|#sponsored\b|promo:|ad:|sponsored by\b|paid partnership with\b|buy now\b|shop now\b|use my (?:promo )?code\b|check out (?:our|my) (?:app|service|product)\b|start your free trial\b|sign up (?:now|today)\b)/i.test(copy);
}

export function interval({count,span}) {
  return count+' post'+(count===1?'':'s')+' per '+(span%day===0 ? (span/day)+' days' : (span/3600000)+' hours');
}

export function assessReddit(report,target,policy,at=Date.now()) {
  const promo=isPromotion(target,policy);
  const {flags,history,limits}=report;
  const result=issue=>({issue,promo});
  if (flags.includes('aiBan') && ['text','realistic','art'].includes(policy?.ai))
    return result('This community restricts AI content. Exclude Reddit or use an original human-created post.');
  if (!promo) return result('');
  if (flags.includes('thread')) return result('Promotion belongs in the designated thread. A standalone post is blocked.');
  if (flags.includes('approval')) return result('Moderator permission may be required. Resolve it with the moderators before posting outside this queue.');
  if (flags.includes('ban')) return result('The community rules or a pinned notice prohibit promotion. Exclude Reddit or develop a noncommercial post.');
  if (policy?.promotion==='none') return result('Promotional language conflicts with No promotion. Check the draft and your declaration.');
  if (report.kind==='unknown' || !report.checked || (report.kind==='api' && !report.rules))
    return result('Check both rules and pinned posts before promoting here. Record a manual review if automatic access is unavailable.');
  // Only windows containing the proposed post can cause a new violation.
  // Check both sides, including scheduled slots that a new earlier post could crowd.
  for (const limit of limits) {
    const times=history.map(h=>h.at).filter(t=>Math.abs(t-at)<limit.span);
    const sorted=[...times,at].sort((a,b)=>a-b);
    for (let i=0;i+limit.count<sorted.length;i++) {
      const end=sorted[i+limit.count];
      if (sorted[i]<=at && end>=at && end-sorted[i]<limit.span)
        return result('Promotion limit reached ('+interval(limit)+'). Check confirmed and reserved dates before rescheduling.');
    }
  }
  return result('');
}

function alternatives(target) {
  const copy=target.redditTitle+' '+target.caption;
  const subject=/\b(video|clip|reels?|filming|camera|edits?)\b/i.test(copy) ? 'editing a short video'
    : /\b(ai|models?|prompts?|llms?)\b/i.test(copy) ? 'checking the accuracy of AI output'
    : /\b(launch|startup|saas|app)\b/i.test(copy) ? 'testing a product idea before building'
    : /\b(ads?|marketing|campaign)\b/i.test(copy) ? 'measuring a campaign with a small audience'
    : 'a common problem in r/'+target.subreddit;
  return [
    'Write a tutorial on '+subject+'. Show the steps, an example and a mistake readers can avoid.',
    'Compare two ways of tackling the same problem. Share the setup, actual results and limits so readers can repeat the test.',
    'Remove sales links, offers and calls to sign up. Disclose any relevant affiliation. If the purpose is still promotional, skip this community.',
  ];
}

export function mountReddit(root,api,onIssue=()=>{}) {
  root.classList.add('reddit-review');
  root.hidden=true;
  root.innerHTML=`
    <div class="reddit-head"><strong></strong><button type="button" data-recheck>Refresh</button></div>
    <div class="reddit-links"><button type="button" data-open-dia>Review in Dia</button><button type="button" data-import-dia>Import rules from Dia</button><a target="_blank" rel="noopener noreferrer">Rules ↗</a><a target="_blank" rel="noopener noreferrer">Pinned posts ↗</a></div>
    <small data-launch role="status" hidden></small>
    <div class="reddit-result" aria-live="polite"></div>
    <section class="reddit-writing">
      <label>Post topic (optional)<textarea data-topic maxlength="1500" rows="2" placeholder="Leave blank for ideas based on the community"></textarea></label>
      <small>Generate up to three educational text posts. Sends the community name, rules, pinned notes, restrictions and topic to Codex using your allowance.</small>
      <button type="button" data-generate>Generate posts from rules</button>
      <p data-progress role="status"></p>
      <div data-posts></div>
    </section>
    <details class="reddit-manual"><summary>Record a manual review</summary>
      <small>Check the imported rules and add any pinned notices. Check the detected limits before saving. Only settings are stored.</small>
      <label>Community rules<textarea maxlength="20000" rows="2" placeholder="Promotion limits and AI restrictions"></textarea></label>
      <label>Pinned notices<textarea maxlength="20000" rows="2" placeholder="Any additional restrictions"></textarea></label>
      <label class="reddit-tick"><input type="checkbox" data-no-pins>No relevant pinned notices</label>
      <p data-detected role="status" hidden></p>
      <label>Standalone promotion<select><option value="">Choose…</option><option value="ban">Prohibited</option><option value="thread">Only in a designated thread</option><option value="approval">Moderator approval required</option><option value="allow">Allowed within the listed limits</option></select></label>
      <div class="reddit-limits"><label>Max posts<input type="text" inputmode="numeric" maxlength="4" placeholder="Optional"></label><label>Per days<input type="text" inputmode="numeric" maxlength="4" placeholder="Optional"></label></div>
      <label class="reddit-tick"><input type="checkbox" data-ai>AI content prohibited</label>
      <label class="reddit-tick"><input type="checkbox" data-checked>I reviewed the rules and announcements for this community.</label>
      <button type="button" data-record>Save review</button><p class="error" role="status"></p>
    </details>
    <details class="reddit-ideas"><summary>Educational alternatives</summary><div></div></details>`;
  // These local notes must not trigger draft autosave or become caption fields.
  for (const event of ['input','change']) root.addEventListener(event,e=>e.stopPropagation());
  const find=s=>root.querySelector(s);
  const [rules,pins]=root.querySelectorAll('.reddit-manual textarea');
  const [count,days]=root.querySelectorAll('.reddit-limits input');
  const checked=find('[data-checked]');
  const manual=find('.reddit-manual');
  const result=find('.reddit-result');
  const error=find('.reddit-manual .error');
  const [ruleLink,pinLink]=root.querySelectorAll('.reddit-links a');
  const open=find('[data-open-dia]');
  const launch=find('[data-launch]');
  const detected=find('[data-detected]');
  let current,report,timer,key,request=0,transfer=0;
  const copy=find('[data-import-dia]');
  const record=find('[data-record]');
  const topic=find('[data-topic]');
  const generate=find('[data-generate]');
  const progress=find('[data-progress]');
  const posts=find('[data-posts]');
  const aiBan=find('[data-ai]');
  let generation=0;
  function invalidate() {
    generation++;
    generate.disabled=false;
    posts.replaceChildren();
    progress.textContent='';
  }
  for (const field of [rules,pins,topic,aiBan]) field.addEventListener('input',invalidate);
  function preview(post,subreddit) {
    const card=api.element('article');
    const save=api.element('button','Save as draft');
    save.type='button';
    const note=api.element('small');
    const clientId=crypto.randomUUID();
    save.onclick=async()=>{
      save.disabled=true;
      note.textContent='';
      try {
        const fields=Object.entries({title:post.title,caption:post.body,network:'reddit',
          'reddit-subreddit':subreddit,'reddit-title':post.redditTitle,promotion:'none',ai:'text'});
        const draft=await api.postJson('/api/drafts',{clientId,fields});
        save.textContent='Saved';
        const link=api.element('a','Open draft ↗');
        link.href='#compose?draftId='+encodeURIComponent(draft.id);
        link.onclick=()=>root.closest('dialog')?.close();
        note.append(link);
        await api.refresh();
      } catch (problem) {
        save.disabled=false;
        note.textContent=problem.message;
      }
    };
    card.append(api.element('strong',post.redditTitle),api.element('p',post.body),
      api.element('small','Rule fit · '+post.fit),save,note);
    if (post.similar) card.prepend(api.element('small','Similar to earlier content. Check before saving.'));
    posts.append(card);
  }
  generate.onclick=async()=>{
    if (!rules.value.trim()) {
      manual.open=true;
      progress.textContent='Import rules from Dia or enter them in Community rules first.';
      return;
    }
    const subreddit=current.target.subreddit.toLowerCase();
    const id=++generation;
    generate.disabled=true;
    progress.textContent='Writing for r/'+subreddit+'…';
    try {
      const data=await api.postJson('/api/reddit/generate',{subreddit,rules:rules.value,pins:pins.value,
        topic:topic.value,banAI:aiBan.checked});
      if (id!==generation) return;
      posts.replaceChildren();
      for (const post of data.posts) preview(post,subreddit);
      progress.textContent=(data.posts.length?'Review the suggestions against the rules and pinned posts.':
        data.reason||'No suitable posts. Try another topic.')+
        (data.filtered?' Filtered out '+data.filtered+' repetitive or unsuitable suggestions.':'');
    } catch (problem) {
      if (id===generation) progress.textContent=problem.message;
    } finally {
      if (id===generation) generate.disabled=false;
    }
  };
  copy.onclick=async()=>{
    const subreddit=current.target.subreddit.toLowerCase();
    const previous=rules.value;
    const id=++transfer;
    copy.disabled=record.disabled=open.disabled=true;
    launch.hidden=false;
    launch.textContent='Reading r/'+subreddit+' rules in Dia…';
    try {
      const data=await api.postJson('/api/reddit/import',{subreddit});
      if (id!==transfer) return;
      if (subreddit!==data.subreddit || !data.rules?.trim()) throw Error('Check the subreddit in Dia and retry.');
      if (previous!==rules.value || (previous && previous!==data.rules && !confirm('Replace the current rules notes with the text from Dia?'))) {
        launch.textContent='Kept your existing notes.';
        return;
      }
      manual.open=true;
      invalidate();
      rules.rows=8;
      rules.value=data.rules;
      checked.checked=false;
      previewRules();
      launch.textContent='Imported r/'+subreddit+' rules. Check the text and pinned notices before saving.';
    } catch (problem) {
      if (id===transfer) launch.textContent=problem.message;
    } finally {
      if (id===transfer) copy.disabled=record.disabled=open.disabled=false;
    }
  };
  open.onclick=async()=>{
    const community=key;
    const subreddit=current.target.subreddit;
    open.disabled=true;
    launch.hidden=false;
    launch.textContent='Opening both tabs…';
    manual.open=true;
    try {
      await api.postJson('/api/reddit/open',{subreddit});
      if (community===key) launch.textContent='Check the rules and community highlights in Dia, then record your review below.';
    } catch (problem) {
      if (community===key) launch.textContent=problem.message;
    } finally {open.disabled=false;}
  };
  function previewRules() {
    const {flags,limits}=interpret([{text:rules.value},{text:pins.value}]);
    const notes=[
      flags.includes('ban') && 'Possible promotion ban · check exceptions',
      flags.includes('thread') && 'Designated thread only',
      flags.includes('approval') && 'Moderator approval',
      flags.includes('aiBan') && 'AI restriction',
      flags.includes('ratio') && 'Check contribution ratio',
      ...limits.map(interval)
    ].filter(Boolean);
    detected.hidden=!rules.value.trim()&&!pins.value.trim();
    detected.textContent=notes.length?'Detected · '+notes.join(' · '):'No specific limit detected. Verify the rules before choosing.';
  }
  rules.oninput=pins.oninput=previewRules;
  function draw() {
    if (!report||!current) return;
    const {target,policy,at}=current;
    const {issue,promo}=assessReddit(report,target,policy,at);
    const node=(value,cls='')=>api.element('p',value,cls);
    onIssue(issue);
    const info=report.kind==='manual'?'Manual review':report.kind==='api'?
      report.rules+' rules · '+report.pins.length+' pinned posts':'No current review';
    const content=[node(info+(report.checked?' · '+new Date(report.checked).toLocaleString():''))];
    if (report.unavailable) content.push(node('Reddit lookup incomplete. Check the links manually.'));
    if (!report.enabled && report.kind==='unknown') content.push(node('Automatic lookup needs approved Reddit access. Use Review in Dia.'));
    if (report.kind==='api') content.push(node('Check community highlights too. The API may omit pinned posts.'));
    for (const [i,id] of report.pins.entries()) {
      const link=api.element('a','Pin '+(i+1)+' ↗');
      Object.assign(link,{href:'https://www.reddit.com/r/'+report.name+'/comments/'+id+'/',target:'_blank',rel:'noopener noreferrer'});
      content.push(link);
    }
    if (report.expires) content.push(node('Recheck by '+new Date(report.expires).toLocaleString()+'.'));
    if (!promo) {
      if (report.flags.includes('thread')) content.push(node('Standalone promotions blocked · designated thread only.'));
      else if (report.flags.includes('ban')) content.push(node('Promotional posts blocked.'));
      else if (report.flags.includes('approval')) content.push(node('Promotion requires moderator review.'));
    }
    if (report.flags.includes('aiBan') && policy?.ai==='none') content.push(node('AI posts restricted.'));
    if (report.sources.length) content.push(node('Restrictions or guidance found in '+report.sources.join(', ')+'.'));
    if (report.flags.includes('ratio')) content.push(node('Verify the community’s contribution ratio yourself. PostCannon cannot count outside posts or comments.'));
    if (report.limits.length) content.push(node('Promotion limits · '+report.limits.map(interval).join(' · ')));
    const past=report.history.filter(h=>h.published);
    content.push(node('Promotions in PostCannon · '+past.length+' confirmed · '+(report.history.length-past.length)+' reserved'));
    if (report.history.length) {
      const dates=api.element('details');
      dates.append(api.element('summary','Promotion dates'));
      for (const entry of report.history) dates.append(node((entry.published?'Confirmed':'Reserved')+' · '+new Date(entry.at).toLocaleString()));
      content.push(dates);
    }
    if (issue) content.push(node(issue,'error'));
    else if (promo) content.push(node('Check exceptions, outside activity and any newer notices before sharing.'));
    const datesOpen = !!result.querySelector('details[open]');
    result.replaceChildren(...content);
    if (datesOpen && result.querySelector('details')) result.querySelector('details').open=true;
    const ideas=find('.reddit-ideas');
    ideas.hidden=!promo;
    ideas.querySelector('div').replaceChildren(...alternatives(target).map(text=>node(text)));
  }
  async function load(body,save=false) {
    clearTimeout(timer);
    const id=++request;
    onIssue('Checking community…');
    const target=current.target;
    result.textContent='Checking community…';
    error.textContent='';
    try {
      const next=await api.postJson('/api/reddit/'+(save?'review':'check'),{subreddit:target.subreddit,except:current.except,...body});
      if (id!==request) return;
      report=next;
      if (save) {manual.open=false;checked.checked=false;}
      draw();
    } catch (problem) {
      if (id!==request) return;
      report=null;
      if (save) error.textContent=problem.message;
      result.textContent='Community check unavailable. Promotions require an up-to-date review.';
    }
  }
  find('[data-recheck]').onclick=()=>load({refresh:true});
  manual.addEventListener('input',event=>{if(event.target!==checked) checked.checked=false;});
  find('[data-record]').onclick=()=>load({rules:rules.value,pins:pins.value,noPins:find('[data-no-pins]').checked,
    mode:find('select').value,banAI:find('[data-ai]').checked,confirmed:checked.checked,
    count:count.value?Number(count.value):null,days:days.value?Number(days.value):null},true);
  return function sync(target,policy,at,except) {
    const name=target?.network==='reddit'&&typeof target.subreddit==='string'&&/^[a-z0-9_]{2,21}$/i.test(target.subreddit)?target.subreddit.toLowerCase():'';
    const next=name?name+'|'+(except||''):'';
    current=name?{target,policy,at:at||Date.now(),except}:null;
    root.hidden=!name;
    if (next===key) {
      if (report?.expires && report.expires<=Date.now()) {report=null;load({});}
      else draw();
      return;
    }
    invalidate(); topic.value='';
    key=next; request++; transfer++; copy.disabled=record.disabled=open.disabled=false; clearTimeout(timer); report=null;
    launch.hidden=detected.hidden=true;
    if (!name) return;
    manual.open=false;
    find('.reddit-ideas').hidden=true;
    for (const field of manual.querySelectorAll('input,select,textarea')) {
      if (field.type==='checkbox') field.checked=false;
      else field.value='';
    }
    error.textContent='';
    find('strong').textContent='r/'+name+' · Community check';
    pinLink.href='https://www.reddit.com/r/'+name+'/hot/';
    ruleLink.href='https://www.reddit.com/r/'+name+'/about/rules/';
    result.textContent='Checking community…';
    timer=setTimeout(()=>load({}),600);
  };
}
