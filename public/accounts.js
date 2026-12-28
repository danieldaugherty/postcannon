const connections = {
  instagram: {
    url: 'https://developers.facebook.com/apps/',
    link: 'Meta Apps ↗',
    steps: 'Use cases → Manage messaging & content on Instagram → Customize → Unified login → Generate access tokens',
    fields: [
      ['IG_TOKEN', 'Instagram access token', 'Paste the token from Meta Apps'],
      ['IG_API_VERSION', 'Graph API version', 'v27.0', 'version'],
    ],
  },
  bluesky: {
    url: 'https://bsky.app/settings/app-passwords',
    link: 'Bluesky App Passwords ↗',
    steps: 'Add App Password → PostCannon → Copy. Leave direct message access off.',
    fields: [
      ['BSKY_HANDLE', 'Bluesky handle', 'you.bsky.social', 'handle'],
      ['BSKY_APP_PASSWORD', 'App password', 'xxxx-xxxx-xxxx-xxxx'],
    ],
  },
};

export function mount(root, api) {
  const { element, names, networkIcon, postJson, notify } = api;
  const rows = new Map();
  const checking = new Set();
  const dialog = element('dialog');
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.replaceChildren());
  let latest = {};
  let requested;

  async function check(network) {
    if (checking.has(network)) return;
    checking.add(network);
    refresh(latest);
    try {
      const result = await postJson('/api/accounts/check', { network });
      notify(names[network] + ' · ' + result.message);
      await api.refresh();
    } catch (error) {
      notify(error.message);
    } finally {
      checking.delete(network);
      refresh(latest);
    }
  }

  function open(network) {
    const setup = connections[network];
    if (!setup) return check(network);
    const form = element('form');
    const heading = element('h2', names[network] + ' setup');
    heading.id = 'account-heading';
    dialog.setAttribute('aria-labelledby', heading.id);
    const link = element('a', setup.link);
    link.href = setup.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const steps = element('p', setup.steps, 'muted');
    const instagram = network === 'instagram';
    const guide = element('a', 'Meta’s setup guide ↗');
    guide.target = '_blank';
    guide.rel = 'noopener noreferrer';
    form.append(heading);
    if (instagram) {
      if (latest.accounts?.instagram?.delivery === 'dia') {
        form.append(element('p', 'You already have review in Dia. Saving a Meta token here enables automatic publishing for new Instagram posts.', 'muted'));
      }
      const links = element('div', null, 'actions');
      const register = element('a', 'Sign in / register ↗');
      register.href = 'https://developers.facebook.com/async/registration';
      register.target = '_blank';
      register.rel = 'noopener noreferrer';
      links.append(register, link);
      form.append(links);
      const login = element('select');
      login.name = 'IG_LOGIN';
      login.append(new Option('Unified login', 'unified'), new Option('Instagram business login', 'instagram'));
      login.value = latest.accounts?.instagram?.login || 'unified';
      const label = element('label', 'Login type in Meta Apps');
      label.append(login);
      form.append(label);
      login.onchange = () => {
        steps.textContent = login.value === 'unified' ? setup.steps
          : 'Instagram → API setup with Instagram business login → Generate access tokens';
        guide.href = 'https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-' +
          (login.value === 'unified' ? 'unified-login' : 'instagram-login') + '/get-started';
      };
      login.onchange();
    } else form.append(link);
    form.append(steps);
    if (instagram) {
      const help = element('details');
      help.append(element('summary', 'First time connecting Instagram?'),
        element('p', 'If Meta Apps shows Page Not Found, sign in and finish developer registration first.'),
        element('p', 'Choose Add account. In Instagram, accept the invitation under Settings → Website permissions → Apps and websites → Tester invites. Return to Meta and choose Generate token.'),
        guide);
      form.append(help);
    }
    for (const [name, label, hint, key] of setup.fields) {
      const wrapper = element('label', label);
      const input = element('input');
      input.name = name;
      input.type = key ? 'text' : 'password';
      input.placeholder = hint;
      input.autocomplete = 'off';
      input.required = true;
      if (key) input.value = latest.accounts?.[network]?.[key] ?? (key === 'version' ? 'v27.0' : '');
      wrapper.append(input);
      if (key === 'version') {
        const advanced = element('details');
        advanced.append(element('summary', 'Advanced'), wrapper);
        form.append(advanced);
        input.oninvalid = () => { advanced.open = true; };
      } else form.append(wrapper);
    }
    const message = element('p', '', 'error');
    message.setAttribute('role', 'alert');
    const actions = element('div', null, 'actions');
    const close = element('button', 'Cancel');
    close.type = 'button';
    close.onclick = () => dialog.close();
    const save = element('button', instagram ? 'Find accounts' : 'Save & test', 'primary');
    const account = element('select');
    if (instagram) {
      const label = element('label', 'Publish as');
      account.name = 'IG_ACCOUNT_ID';
      account.required = true;
      label.hidden = account.disabled = true;
      label.append(account);
      form.append(label);
      form.addEventListener('input', event => {
        message.textContent = '';
        if (event.target === account) return;
        account.replaceChildren();
        label.hidden = account.disabled = true;
        save.textContent = 'Find accounts';
      });
    }
    actions.append(close, save);
    form.append(element('small', 'Connection tests never publish a post.', 'muted'), message, actions);
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      const input = { network, ...Object.fromEntries(new FormData(form)) };
      save.disabled = true;
      message.textContent = '';
      try {
        if (instagram && account.disabled) {
          save.textContent = 'Finding accounts…';
          const { accounts } = await postJson('/api/accounts/instagram/lookup', input);
          if (!form.isConnected || ['IG_LOGIN','IG_API_VERSION','IG_TOKEN'].some(key => form.elements[key].value !== input[key])) return;
          if (accounts.length > 1) account.append(new Option('Choose your Instagram account', ''));
          for (const { id, handle } of accounts) account.append(new Option('@' + handle, id));
          account.parentElement.hidden = account.disabled = false;
          account.focus();
          return;
        }
        await postJson('/api/accounts', input);
        if (form.isConnected) dialog.close();
        await api.refresh();
        await check(network);
      } catch (error) {
        message.textContent = error.message;
      } finally {
        save.textContent = instagram && account.disabled ? 'Find accounts' : 'Save & test';
        save.disabled = false;
      }
    };
    dialog.replaceChildren(form);
    dialog.showModal();
  }

  const list = element('div', null, 'account-list panel');
  root.append(list);
  for (const [network, name] of Object.entries(names)) {
    const row = element('section', null, 'account-row');
    const info = element('div');
    const heading = element('h3', name);
    const message = element('p', '', 'muted');
    const detail = element('small');
    const actions = element('div', null, 'actions');
    const test = element('button', 'Test connection');
    test.setAttribute('aria-label', 'Test connection for ' + name);
    test.onclick = () => check(network);
    actions.append(test);
    let dia;
    if (network === 'instagram') {
      dia = element('button', 'Use Dia');
      dia.onclick = async () => {
        const review = latest.accounts?.instagram?.delivery === 'dia';
        const handle = review ? window.prompt('Instagram handle to check in Dia. Leave blank to clear it.',
          latest.accounts.instagram.handle || '') : undefined;
        if (handle === null) return;
        dia.disabled = true;
        try {
          await postJson('/api/accounts', { network, delivery:'dia', handle });
          await api.refresh();
          notify(review ? 'Instagram review profile updated.' : 'Instagram posts will wait for you in Queue.');
        } catch (error) { notify(error.message); }
        finally { dia.disabled = false; }
      };
      actions.append(dia);
    }
    let settings;
    if (connections[network]) {
      settings = element('button');
      settings.onclick = () => open(network);
      actions.append(settings);
    }
    info.append(heading, message, detail);
    row.append(networkIcon(network), info, actions);
    list.append(row);
    rows.set(network, { heading, message, detail, test, settings, dia });
  }

  function refresh(state) {
    latest = state;
    for (const [network, row] of rows) {
      const health = state.health?.[network];
      const name = names[network];
      const connected = state.configured?.[network];
      const pending = checking.has(network);
      const reviewIG = network === 'instagram' && state.accounts?.instagram?.delivery === 'dia';
      if (row.dia) {
        row.dia.textContent = reviewIG ? 'Edit handle' : 'Use Dia';
        row.dia.disabled = pending;
      }
      const handle = health?.handle || state.accounts?.[network]?.handle;
      row.heading.textContent = name + (handle ? '  @' + handle : '');
      row.test.disabled = pending;
      row.test.textContent = pending ? 'Checking…' : reviewIG ? 'Open Instagram in Dia' : 'Test connection';
      row.test.setAttribute('aria-label', reviewIG ? 'Open Instagram in Dia' : 'Test connection for ' + name);
      if (row.settings) {
        row.settings.textContent = reviewIG ? 'Set up direct publishing' : connected ? 'Settings' : 'Set up';
        row.settings.setAttribute('aria-label', row.settings.textContent + ' ' + name);
        row.settings.disabled = pending;
      }
      const method = row.settings && !reviewIG ? 'Direct publishing' : 'Review in Dia';
      row.detail.textContent = method + (health?.checkedAt ? ' · Checked ' + new Date(health.checkedAt).toLocaleString() : '');
      row.message.textContent = health?.message ?? (row.settings
        ? (connected ? 'Test saved credentials.' : 'Connect an account to publish.')
        : 'Test opens the composer in Dia.');
      row.message.className = health?.status === 'error' ? 'error' : 'muted';
    }
    if (requested && latest.accounts && !root.hidden) show({ setup: requested });
  }
  function show({ setup } = {}) {
    requested = Object.hasOwn(connections, setup) ? setup : undefined;
    if (!requested || !latest.accounts) return;
    requested = undefined;
    if (!dialog.open) open(setup);
  }
  return { refresh, open, show };
}
