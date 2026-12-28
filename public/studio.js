import { mountReddit } from './reddit.js';
import { mount as analytics } from './analytics.js';
import { mount as recommendations } from './recommendations.js';
import { mount as publicationHistory } from './history.js';
import { mount as imports } from './imports.js';
import { mount as mountEditor } from './editor.js';
import { mount as calendar } from './calendar.js';
import { mount as workshop } from './workshop.js';
import { mount as notifications } from './notifications.js';
import { mount as accounts } from './accounts.js';
import { mount as compose } from './composer.js';
import { mount as ideas } from './creative.js';
import { mount as library } from './memory.js';
import { mount as queue } from './queue.js';

const names = { instagram: 'Instagram', tiktok: 'TikTok', x: 'X', bluesky: 'Bluesky', reddit: 'Reddit' };
function withInsights(mount) {
  return (root, api) => {
    const view = mount(root, api);
    const insights = recommendations(root, api);
    return {
      refresh(state) {
        view.refresh(state);
        return insights.refresh(state);
      },
      async show(params) {
        await view.show(params);
        return insights.show();
      },
    };
  };
}
const views = {
  'Create': [
    ['ideas', 'Ideas', 'bulb', withInsights(ideas)],
    ['workshop', 'Workshop', 'messages', withInsights(workshop)],
    ['compose', 'Compose', 'pencil-plus', compose],
    ['drafts', 'Drafts', 'files'],
    ['library', 'Library', 'photo-video', library],
    ['imports', 'Import videos', 'folder-plus', imports],
  ],
  'Publish': [
    ['queue', 'Queue', 'stack-2', queue],
    ['calendar', 'Calendar', 'calendar-week', calendar],
    ['history', 'History', 'history', publicationHistory],
    ['analytics', 'Analytics', 'chart-bar', analytics],
  ],
  'Settings': [['accounts', 'Accounts', 'users', accounts]],
};
const $ = selector => document.querySelector(selector);
const modules = new Map();
let toastTimer;
let current;
let revision;
let refreshNumber = 0;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function icon(name) {
  const item = element('i', null, 'ti ti-' + name);
  item.setAttribute('aria-hidden', 'true');
  return item;
}
function networkIcon(network) {
  const item = icon('brand-' + network);
  item.classList.add('brand-icon', 'network-' + network);
  item.title = names[network];
  return item;
}
function notify(message) {
  clearTimeout(toastTimer);
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 5000);
}
async function call(path, options) {
  const response = await fetch(path, options);
  if (response.status === 304) return null;
  const body = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(body?.error || 'Request failed. Try again.'), {
    status: response.status, data: body,
  });
  return body;
}
function postJson(path, data) {
  return call(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
}
function toggleMenu(open) {
  document.body.classList.toggle('show-menu', open);
  $('#menu').setAttribute('aria-expanded', open);
  $('#shade').hidden = !open;
  if (open) $('nav a[aria-current]')?.focus();
}
function openView() {
  const [section, query] = location.hash.slice(1).split('?');
  if (section === 'workspace') return $('#workspace').focus();
  const next = modules.has(section) ? section : 'compose';
  const { title, root, instance } = modules.get(next);
  for (const [key, item] of modules) {
    item.root.hidden = key !== next;
    if (key === next) item.link.setAttribute('aria-current', 'page');
    else item.link.removeAttribute('aria-current');
  }
  const previous = current;
  current = next;
  $('#title').textContent = title;
  document.title = title + ' · PostCannon';
  toggleMenu(false);
  if (previous !== current) window.scrollTo(0, 0);
  root.setAttribute('aria-label', title);
  Promise.resolve(instance?.show?.(Object.fromEntries(new URLSearchParams(query)))).catch(e => notify(e.message));
}
function navigate(view, params = {}) {
  if (!modules.has(view)) return;
  const query = new URLSearchParams(Object.entries(params).filter(([,value]) => value != null)).toString();
  const hash = '#' + view + (query ? '?' + query : '');
  if (location.hash !== hash) history.pushState(null, '', hash);
  openView();
}

function render(state) {
  alerts.refresh(state);
  editor.refresh(state);
  for (const { instance } of modules.values()) instance?.refresh?.(state);
  const counts = {
    drafts: state.drafts.length,
    queue: state.posts.filter(post => post.targets.some(t => !['canceled','published'].includes(t.status))).length,
    ideas: state.creative.ideas.filter(i => i.status === 'new' && i.briefId === state.creative.activeBriefId).length,
  };
  for (const [id, n] of Object.entries(counts)) {
    const badge = modules.get(id).count;
    badge.textContent = n || '';
    badge.hidden = !n;
  }
}

function setOnline(ok) {
  $('#connection').textContent = ok ? 'Running locally' : 'Reconnecting…';
  $('.local').classList.toggle('disconnected', !ok);
  $('#offline').hidden = ok;
}
async function refresh({ poll = false } = {}) {
  const sequence = ++refreshNumber;
  let state;
  try {
    const response = await fetch('/api/state', { headers: poll && revision ? { 'If-None-Match': revision } : {} });
    if (response.status !== 304) {
      if (!response.ok) throw new Error('Could not load PostCannon.');
      state = await response.json();
    }
    if (sequence !== refreshNumber) return;
    setOnline(true);
    if (!state) return;
    revision = response.headers.get('ETag');
  } catch (error) {
    if (sequence === refreshNumber) setOnline(false);
    if (!poll) throw error;
    return;
  }
  render(state);
}
const api = { element, icon, networkIcon, names, notify, call, postJson, navigate, refresh,
  editPost: (postId,network) => editor.show({postId,network}),
  confirmPublication: (post, target) => modules.get('history').instance.confirm(post, target),
  openAccount: network => modules.get('accounts').instance.open(network),
};
const editor = mountEditor($('#editor'), api);
const alerts = notifications($('#utilities'), api);
for (const [group, entries] of Object.entries(views)) {
  const nav = element('div', null, 'nav-group');
  nav.append(element('p', group));
  for (const [key, title, glyph, mount] of entries) {
    const link = element('a');
    link.href = '#' + key;
    const count = element('span', '', 'number');
    count.hidden = true;
    link.append(icon(glyph), element('span', title), count);
    link.onclick = () => toggleMenu(false);
    nav.append(link);
    const root = document.getElementById(key);
    modules.set(key, { link, title, count, root, instance: mount?.(root, api) });
  }
  $('nav').append(nav);
}
$('#menu').onclick = () => toggleMenu($('#shade').hidden);
$('#shade').onclick = () => toggleMenu(false);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('#shade').hidden) { toggleMenu(false); $('#menu').focus(); }
});
window.addEventListener('hashchange', openView);
openView();
// A dedicated review link keeps the user's current composition untouched.
const community = new URLSearchParams(location.hash.split('?')[1]).get('community');
if (/^[a-z0-9_]{2,21}$/i.test(community || '')) {
  const dialog = document.createElement('dialog');
  const panel = element('section');
  const close = element('button','Close');
  close.onclick = () => dialog.close();
  dialog.append(panel,close);
  document.body.append(dialog);
  mountReddit(panel,api)({network:'reddit',subreddit:community},{promotion:'none',ai:'none'});
  dialog.showModal();
}
refresh().catch(e => notify(e.message));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh({ poll: true });
});
setInterval(() => {
  if (!document.hidden || localStorage.getItem('postcannon.alerts') === 'on') refresh({ poll: true });
}, 4500);
