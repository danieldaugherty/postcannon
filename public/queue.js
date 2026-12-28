import { mountReddit } from './reddit.js';
import { formatLocal } from './time.js';
import { deliveryIssue, policyAsset } from './policy.js';
import { reviewLink } from './handoff.js';
export const statuses = {
  scheduled: 'Scheduled', ready: 'Needs review', uploading: 'Uploading', submitting: 'Submitting',
  published: 'Published', failed: 'Failed', verify: 'Verify on platform', canceled: 'Canceled',
};
function link(label, href, download) {
  const node = document.createElement('a');
  node.textContent = label;
  node.className = 'button';
  node.href = href;
  if (download !== undefined) node.download = download;
  else {
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
  }
  return node;
}

function renderDelivery(post, target, api, assets) {
  const { element, names, postJson, refresh } = api;
  const row = element('div', undefined, 'delivery');
  const header = element('div', undefined, 'delivery-header');
  const status = element('span', statuses[target.status], 'status');
  status.dataset.status = target.status;
  header.append(api.networkIcon(target.network), element('strong', names[target.network]));
  if (target.delivery === 'dia') header.append(element('small', 'Review in Dia'));
  if (target.handle) header.append(element('small', '@' + target.handle));
  const due = target.due ?? post.due;
  header.append(element('small', formatLocal(due)), status);
  row.append(header);
  const actions = element('div', undefined, 'actions');
  const feedback = element('p', [
    target.message,
    (target.stagedObject || target.cleanupPending) ? 'Temporary Instagram storage cleanup pending.' : '',
  ].filter(Boolean).join(' '), 'muted');
  feedback.setAttribute('role', 'status');
  let redditBlocked = target.network==='reddit';
  const gated = new Set();
  function gate(issue) {
    redditBlocked = !!issue;
    for (const control of gated) control.disabled=redditBlocked;
  }
  const button = (label, action, guarded=false) => {
    const control = element('button', label);
    if (guarded) {
      gated.add(control);
      control.disabled=redditBlocked;
    }
    control.addEventListener('click', async () => {
      control.disabled = true;
      try {
        await action();
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        control.disabled = guarded && redditBlocked;
      }
    });
    actions.append(control);
  };
  const path = `/api/posts/${post.id}/${target.network}`;
  async function change(operation, data = {}) {
    await postJson(`${path}/${operation}`, { version: target.version ?? 0, ...data });
    await refresh();
  }
  const blocked = deliveryIssue(target, policyAsset(assets,assets?.[target.assetId ?? post.assetId]));
  if (['ready','scheduled'].includes(target.status)) {
    if (blocked) row.append(element('p',blocked,'error'));
    else for (const step of target.policy.steps ?? []) row.append(element('p',step,'policy-note'));
  }
  if (target.network === 'reddit' && ['scheduled','ready'].includes(target.status)) {
    const section = element('section');
    row.append(section);
    mountReddit(section,api,gate)(target,target.policy,target.status==='ready'?Date.now():Date.parse(due),post.id);
  }
  if (target.status === 'ready' && !blocked) {
    const isReddit = target.network === 'reddit';
    const assetId = target.assetId ?? post.assetId;
    button('Prepare in Dia', async () => {
      feedback.textContent = 'Opening Dia…';
      const { message } = await postJson(`${path}/prepare`, { version: target.version ?? 0 });
      feedback.textContent = message;
    },isReddit);
    if (isReddit) {
      row.append(element('p', `r/${target.subreddit} · ${target.redditTitle}`));
      if (target.flair) row.append(element('p', `Flair: ${target.flair}`, 'muted'));
      if (target.flair) button('Copy flair', () => navigator.clipboard.writeText(target.flair));
      button('Copy title', () => navigator.clipboard.writeText(target.redditTitle));
    }
    if (target.caption) {
      row.append(element('p', target.caption));
      button('Copy caption', () => navigator.clipboard.writeText(target.caption));
    }
    if (assetId) {
      button('Show file in Finder', async () => {
        const { message } = await postJson(path + '/reveal', {});
        feedback.textContent = message;
      },isReddit);
      actions.append(link('Download media', '/media/' + assetId, ''));
    }
    if (target.coverId) actions.append(link('Download cover', '/media/' + target.coverId, 'cover.jpg'));
    if (isReddit) {
      button('Open blank in Dia', async () => {
        const { message } = await postJson(path+'/prepare',{version:target.version??0,blank:true});
        feedback.textContent=message;
      },true);
      row.append(element('small','Prepare in Dia passes the title and eligible text in the URL. Open blank to paste them yourself.'));
    } else actions.append(link('Open ' + names[target.network], reviewLink(target, !!assetId)));
    row.append(element('small', target.network === 'instagram'
      ? 'Copy the caption, then choose Create → Post in Instagram. Add the file from Finder, check the profile, paste your caption and share. Mark published here afterward.'
      : 'Check the account and attachments in Dia before publishing. If you need to sign in, reopen the composer afterward.'));
  }
  if (['ready', 'verify'].includes(target.status)) {
    button('Mark published', () => api.confirmPublication(post, target));
  }
  if (target.status === 'scheduled') {
    if (target.caption) row.append(element('p', target.caption));
    button('Edit or reschedule', () => api.editPost(post.id, target.network));
  }
  if (target.authentication && target.status === 'failed') button('Check account', () => api.navigate('accounts'));
  if (target.status === 'failed' && !blocked) button('Retry', () => change('retry'));
  if (target.status === 'verify') button('Retry after checking', async () => {
    if (window.confirm('I checked the destination and confirmed this post is absent.')) {
      await change('retry', { checked: true });
    }
  });
  if (['scheduled', 'ready', 'failed'].includes(target.status)) button('Cancel', () => change('cancel'));
  if (target.url) actions.append(link('View post', target.url));
  row.append(feedback, actions);
  return row;
}


export function mount(root, api) {
  const { element } = api;
  let previous;
  let postId;
  function focus() {
    if (!postId) return;
    const node = document.getElementById('post-' + postId);
    if (node) {
      node.tabIndex = -1;
      node.focus();
      node.scrollIntoView({ block: 'center' });
      postId = undefined;
    }
  }
  function nextTime(post) {
    return Math.min(...post.targets.filter(t => !['published','canceled'].includes(t.status)).map(t => Date.parse(t.due ?? post.due)));
  }
  function refresh(state) {
    const posts = state.posts.filter(post => post.targets.some(t => !['published', 'canceled'].includes(t.status)))
      .sort((a,b) => nextTime(a) - nextTime(b));
    const key = JSON.stringify(posts);
    if (key === previous) return;
    previous = key;
    // Polling can change another delivery while a moderator notice is being
    // entered. Keep the active review and notification focus across redraws.
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    const focusCard = focused?.matches('.post-card') ? focused.id : null;
    const reviews = new Map();
    for (const panel of root.querySelectorAll('.reddit-review')) {
      const inputs = [...panel.querySelectorAll('input, select, textarea')];
      if (!panel.querySelector('.reddit-manual')?.open) continue;
      reviews.set(panel.closest('.post-card').id,{
        name:panel.querySelector('strong').textContent, inputs, focus:inputs.indexOf(focused)
      });
    }
    root.replaceChildren();
    if (!posts.length) {
      const panel = element('div', null, 'panel empty');
      const start = element('a', 'Compose a post', 'button primary');
      start.href = '#compose';
      panel.append(api.icon('stack-2'), element('h2', 'Your queue is empty'),
        element('p', 'Scheduled posts and handoffs for review will appear here.', 'muted'), start);
      root.append(panel);
    }
    for (const post of posts) {
      const card = element('article', null, 'post-card panel');
      card.id = 'post-' + post.id;
      const header = element('header');
      header.append(element('h2', post.title));
      if (nextTime(post) < Date.now() - 60000 && post.targets.some(t => t.status === 'ready')) {
        header.append(element('small', 'Overdue · review required', 'error'));
      }
      card.append(header);
      for (const target of post.targets) card.append(renderDelivery(post, target, api, state.assets));
      root.append(card);
      const review = reviews.get(card.id);
      const panel = card.querySelector('.reddit-review');
      if (review && panel?.querySelector('strong').textContent===review.name) {
        panel.querySelector('.reddit-manual').open=true;
        const fields=panel.querySelectorAll('input, select, textarea');
        fields.forEach((field,index)=>{
          if (field.type==='checkbox') field.checked=review.inputs[index].checked;
          else field.value=review.inputs[index].value;
        });
        fields[review.focus]?.focus({preventScroll:true});
      }
    }
    if (focusCard && !postId) {
      const card=document.getElementById(focusCard);
      if (card) { card.tabIndex=-1; card.focus({preventScroll:true}); }
    }
    focus();
  }
  return { refresh, show(params) { postId = params.postId; focus(); } };
}
