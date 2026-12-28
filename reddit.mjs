import { generateRedditPosts } from './reddit-writing.mjs';
import { openDia, copyDiaRules } from './dia.mjs';
export { interpret } from './public/reddit.js';
import { assessReddit, isPromotion, interpret } from './public/reddit.js';

const day = 86400000;
const nameOf = value => typeof value === 'string' && /^[a-z0-9_]{2,21}$/i.test(value) ? value.toLowerCase() : '';
function history(posts, name, except, now) {
  const dates = [];
  for (const post of posts) {
    if (post.id === except) continue;
    const row=post.targets.find(t=>t.network==='reddit' && nameOf(t.subreddit)===name);
    if (!row || !isPromotion(row,row.policy) || !['scheduled','ready','published','verify','uploading','submitting'].includes(row.status)) continue;
    const published=row.status==='published';
    const at=Date.parse((published && row.publishedAt) || row.due || post.due);
    if (Number.isFinite(at)) dates.push({at:published ? at : Math.max(now,at),published});
  }
  return dates.sort((a,b)=>a.at-b.at);
}

function fromManual(input, now) {
  const {rules,pins,noPins,mode,confirmed,count,days,banAI}=input;
  if (confirmed!==true || !['allow','ban','thread','approval'].includes(mode) ||
      typeof rules!=='string' || !rules.trim() || rules.length>20000 ||
      typeof pins!=='string' || pins.length>20000 || (!pins.trim() && noPins!==true)) {
    throw Object.assign(Error('Review the rules and pinned posts, then confirm the restriction.'),{status:400});
  }
  const data=interpret([{source:'Community rules',text:rules},{source:'Pinned notices',text:pins}]);
  if (mode!=='allow') data.flags.push(mode);
  if (banAI===true) data.flags.push('aiBan');
  if (count!=null || days!=null) {
    if (!Number.isInteger(count)||count<1||count>1000||!Number.isInteger(days)||days<1||days>3660)
      throw Object.assign(Error('Enter both a post count and a number of days.'),{status:400});
    data.limits.push({count,span:days*day});
  }
  return {...data,kind:'manual',checked:now,expires:now+day};
}

export function createReddit(ctx, {env=process.env, request=fetch, copyRules=copyDiaRules, clock=Date.now}={}) {
  const cache=new Map(), pending=new Map();
  const enabled=env.REDDIT_APPROVED==='true' && !!env.REDDIT_ACCESS_TOKEN && !!env.REDDIT_USER_AGENT;
  let retryAt=0;
  async function get(path) {
    if (clock()<retryAt) throw Error();
    const response=await request('https://oauth.reddit.com'+path,{
      headers:{Authorization:'Bearer '+env.REDDIT_ACCESS_TOKEN,'User-Agent':env.REDDIT_USER_AGENT},
      redirect:'error',signal:AbortSignal.timeout(7000),
    });
    if (response.status===429) retryAt=clock()+Math.max(60,Number(response.headers?.get('retry-after'))||60)*1000;
    if (!response.ok) throw Error();
    return response.json();
  }
  async function fetchRules(name) {
    const rules=await get('/r/'+name+'/about/rules?raw_json=1');
    if (!Array.isArray(rules?.rules)) throw Error();
    const docs=rules.rules.filter(r=>r.kind!=='comment').map((r,i)=>{
      if (typeof r.short_name!=='string' || typeof r.description!=='string') throw Error();
      return {source:'Rule '+(i+1),title:r.short_name,text:r.description};
    });
    const listing=await get('/r/'+name+'/hot?limit=25&raw_json=1');
    if (!Array.isArray(listing?.data?.children)) throw Error();
    const pins=[];
    for (const {data:post} of listing.data.children) {
      if (nameOf(post?.subreddit)!==name || typeof post.stickied!=='boolean') throw Error();
      if (!post.stickied) continue;
      if (!/^[a-z0-9]+$/i.test(post.id)||typeof post.title!=='string'||typeof post.selftext!=='string') throw Error();
      pins.push(post.id);
      docs.push({source:'Pin '+pins.length,title:post.title,text:post.selftext});
    }
    const now=clock();
    return {...interpret(docs),kind:'api',pins,rules:docs.length-pins.length,checked:now,expires:now+15*60000};
  }
  async function load(subreddit, force=false) {
    const name=nameOf(subreddit);
    if (!name||!enabled) return;
    const cached=cache.get(name);
    if (pending.has(name)) return pending.get(name);
    if (cached && cached.expires>clock() && (!force || clock()-cached.checked<30000)) return;
    const work=fetchRules(name).then(data=>cache.set(name,data)).catch(()=>{
      // Retain previous restrictions during an outage, never a stale permission.
      cache.set(name,{flags:cached?.flags??[],limits:cached?.limits??[],sources:cached?.sources??[],
        kind:'error',checked:clock(),expires:clock()+60000});
    }).finally(()=>pending.delete(name));
    pending.set(name,work);
    await work;
  }
  function report(name, except, extra=[]) {
    const now=clock();
    const cached=cache.get(name);
    const manual=ctx.state.redditReviews?.['r/'+name];
    const live=cached?.kind==='api' && cached.expires>now;
    const fresh=manual?.expires>now;
    const data=live && cached.rules ? cached : fresh ? manual : live ? cached : null;
    const inputs=[cached,manual].filter(Boolean);
    return {name,kind:data?.kind??'unknown',checked:data?.checked,expires:data?.expires,enabled,
      unavailable:enabled&&!live, pins:live ? cached.pins : [],rules:live ? cached.rules : undefined,
      flags:[...new Set(inputs.flatMap(v=>v.flags))],sources:[...new Set(inputs.flatMap(v=>v.sources))],
      limits:[...new Map(inputs.flatMap(v=>v.limits).map(l=>[l.count+'/'+l.span,l])).values()],
      history:history([...ctx.state.posts,...extra],name,except,now)};
  }
  function enforce(post, except, extra=[], handoff=false) {
    const target=post.targets.find(t=>t.network==='reddit');
    if (!target) return;
    const name=nameOf(target.subreddit);
    const current=report(name,except,extra);
    const at=handoff ? clock() : Date.parse(target.due??post.due);
    const issue=assessReddit(current,target,target.policy,at).issue;
    if (issue) ctx.fail(400,'r/'+name+' · '+issue);
    if (!handoff) target.redditReview={kind:current.kind,checked:current.checked,limits:current.limits,flags:current.flags};
  }
  async function route(req,res,path) {
    if (req.method!=='POST'||!['/api/reddit/check','/api/reddit/review','/api/reddit/open','/api/reddit/import','/api/reddit/generate'].includes(path)) return false;
    if (req.headers.origin!=='http://'+req.headers.host) ctx.fail(403,'Open the local dashboard.');
    const input=await ctx.readJson(req);
    const name=nameOf(input.subreddit);
    if (!name) ctx.fail(400,'Enter the community name without r/.');
    if (path.endsWith('/generate')) {
      ctx.send(res,200,await generateRedditPosts(ctx,name,input,report));
      return true;
    }
    if (path.endsWith('/import')) {
      const rules=await copyRules(name,req.headers.origin).catch(()=>null);
      if (!rules || rules.length>20000) ctx.fail(422,'Could not read r/'+name+'. Open Review in Dia, wait for Community Rules and retry. Check macOS Accessibility if needed.');
      ctx.send(res,200,{subreddit:name,rules});
      return true;
    }
    if (path.endsWith('/open')) {
      const base='https://www.reddit.com/r/'+name;
      try {
        await openDia(base+'/hot/');
        await openDia(base+'/about/rules/');
      } catch {
        ctx.fail(502,'Could not open both tabs in Dia. Use the links below.');
      }
      ctx.send(res,200,{opened:true});
      return true;
    }
    if (path.endsWith('/review')) {
      const record=fromManual(input,clock());
      ctx.state.redditReviews??={};
      ctx.state.redditReviews['r/'+name]=record;
      ctx.save();
    }
    await load(name,input.refresh===true);
    ctx.send(res,200,report(name,input.except));
    return true;
  }
  return {route,load,enforce,report};
}
