import { formatLocal } from './time.js';

export function mount(root, api) {
  const { element, icon, networkIcon, postJson, names } = api;
  const toggle = element('button', undefined, 'alerts-toggle');
  const number = element('span', '', 'number');
  toggle.append(icon('bell'), number);
  toggle.setAttribute('aria-label','Notifications');
  toggle.setAttribute('aria-expanded','false');
  const popover = element('div', undefined, 'alerts-popover panel');
  popover.hidden = true;
  const header = element('header', null, 'actions');
  const read = element('button','Mark all read');
  header.append(element('h2','Notifications'), read);
  const list = element('div', null, 'alerts-list');
  const desktop = element('button');
  desktop.hidden = !('Notification' in window);
  const hint = element('small','Desktop alerts work while this dashboard is open.');
  popover.append(header,list,desktop,hint);
  root.append(toggle,popover);
  let items = [];
  let signature;
  let claiming = false;
  function close() {
    popover.hidden = true;
    toggle.setAttribute('aria-expanded','false');
  }
  toggle.onclick = () => {
    if (!popover.hidden) return close();
    popover.hidden = false;
    toggle.setAttribute('aria-expanded','true');
  };
  document.addEventListener('click', event => { if (!root.contains(event.target)) close(); });
  document.addEventListener('keydown', event => {
    if (!popover.hidden && event.key === 'Escape') { close(); toggle.focus(); }
  });
  const enabled = () => 'Notification' in window && Notification.permission === 'granted' &&
    localStorage.getItem('postcannon.alerts') === 'on';
  function buttonText() {
    desktop.textContent = enabled() ? 'Disable desktop alerts' : 'Enable desktop alerts';
  }
  buttonText();
  desktop.onclick = async () => {
    if (enabled()) localStorage.removeItem('postcannon.alerts');
    else if (await Notification.requestPermission() === 'granted') localStorage.setItem('postcannon.alerts','on');
    else api.notify('Allow notifications in browser settings to get desktop alerts.');
    buttonText();
    announce();
  };
  async function mark(ids) {
    try {
      await postJson('/api/alerts/read', {ids:ids.slice(0,500)});
      await api.refresh();
    } catch (error) { api.notify(error.message); }
  }
  read.onclick = () => mark(items.filter(item=>!item.read).map(item=>item.id));
  function openPost(item) {
    close();
    api.navigate('queue', { postId:item.postId });
    mark([item.id]);
  }
  async function announce() {
    const outstanding = items.filter(item=>!item.read && !item.claimed).slice(0,500);
    if (!outstanding.length || !enabled() || claiming) return;
    claiming = true;
    try {
      const result = await postJson('/api/alerts/claim', {ids:outstanding.map(item=>item.id)});
      const messages = outstanding.filter(item=>result.ids.includes(item.id));
      if (!messages.length) return;
      // Group a burst (for example a batch going due) into one desktop alert.
      const item = messages[0];
      const title = messages.length === 1 ? names[item.network] + ' · ' + item.text : messages.length + ' deliveries need attention';
      const notification = new Notification(title, {
        body:messages.length === 1 ? item.title : 'Open PostCannon to review the queue.',
        tag:item.id, icon:'/icon.svg',
      });
      notification.onclick = () => {
        window.focus();
        if (messages.length === 1) openPost(item);
        else api.navigate('queue');
        notification.close();
      };
    } catch {
      api.notify('Desktop notification unavailable. Your queue is up to date.');
    } finally { claiming = false; }
  }
  function refresh(state) {
    const key = JSON.stringify(state.alerts);
    if (signature === key) return;
    signature = key;
    items = state.alerts;
    const unread = items.filter(item=>!item.read).length;
    number.hidden = !unread;
    number.textContent = unread;
    read.hidden = !unread;
    list.replaceChildren();
    if (!items.length) list.append(element('p','No pending actions.', 'muted'));
    for (const item of items) {
      const row = element('button', null, 'alert-row');
      row.dataset.read = item.read;
      const info = element('span');
      info.append(element('strong',item.text + ' · ' + names[item.network]), element('span',item.title),
        element('small',formatLocal(item.at)));
      row.append(networkIcon(item.network), info);
      row.onclick = () => openPost(item);
      list.append(row);
    }
    announce();
  }
  return {refresh};
}
