// The app window: a "Master control" tab (the hub's /ui/ page) and a "Connect AI tools" tab.
const api = window.agentHub;
const $ = (id) => document.getElementById(id);

function show(view) {
  for (const tab of document.querySelectorAll('.tab')) tab.setAttribute('aria-selected', String(tab.dataset.view === view));
  for (const v of document.querySelectorAll('.view')) v.classList.toggle('shown', v.id === view);
  if (view === 'connect') renderTools();
}
for (const tab of document.querySelectorAll('.tab')) tab.addEventListener('click', () => show(tab.dataset.view));

const lastResult = {};

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'onclick') e.addEventListener('click', v);
    else e.setAttribute(k, v);
  }
  for (const kid of kids) if (kid != null) e.append(kid);
  return e;
}

async function connect(id, button) {
  if (button) button.disabled = true;
  lastResult[id] = await api.connect(id);
  await renderTools();
}

async function renderTools() {
  const tools = await api.toolStatus();
  const list = $('tools');
  list.replaceChildren(
    ...tools.map((t) => {
      const badge = !t.installed
        ? el('span', { class: 'badge' }, 'Not installed')
        : t.connectedHere
          ? el('span', { class: 'badge ok' }, 'Connected')
          : null;
      const r = lastResult[t.id];
      const button = !t.installed
        ? el('button', { class: 'secondary', onclick: () => api.openExternal(t.installUrl) }, 'How to install')
        : el('button', { class: t.connectedHere ? 'secondary' : 'primary', onclick: (e) => connect(t.id, e.currentTarget) }, t.connectedHere ? 'Reconnect' : 'Connect');
      return el(
        'div',
        { class: 'card' },
        el(
          'div',
          { class: 'text' },
          el('div', { class: 'name' }, t.name, badge),
          el('div', { class: 'detail' }, t.detail),
          r ? el('div', { class: 'result ' + (r.ok ? 'ok' : 'bad') }, r.message) : null,
        ),
        button,
      );
    }),
  );
  const todo = tools.filter((t) => t.installed && !t.connectedHere);
  $('connect-all').disabled = todo.length === 0;
  $('connect-all').textContent = todo.length === 0 ? 'Everything found is connected' : `Connect everything found (${todo.length})`;
  return tools;
}

$('connect-all').addEventListener('click', async (e) => {
  e.currentTarget.disabled = true;
  const tools = await api.toolStatus();
  for (const t of tools) if (t.installed && !t.connectedHere) lastResult[t.id] = await api.connect(t.id);
  await renderTools();
});
$('refresh').addEventListener('click', () => {
  for (const k of Object.keys(lastResult)) delete lastResult[k];
  renderTools();
});
$('copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('try-prompt').textContent);
  $('copied').textContent = 'Copied.';
  setTimeout(() => ($('copied').textContent = ''), 2000);
});

(async () => {
  const s = await api.hubState();
  const hub = $('hub');
  if (s.kind === 'error') {
    hub.textContent = 'Hub not running';
    hub.className = 'bad';
    $('control').replaceChildren(el('div', { class: 'banner' }, s.message));
  } else {
    hub.textContent = s.kind === 'own' ? `Hub running at ${s.url}` : `Using the hub already running at ${s.url}`;
    hub.className = 'ok';
    hub.title = s.kind === 'own' ? `Messages are saved in ${s.db}` : 'Another hub (for example one started by setup.sh) was already running, so this app uses it.';
    $('control-frame').src = `${s.url}/ui/`;
  }
  // First time, or nothing connected yet: start on the Connect tab.
  const tools = await renderTools();
  if (!tools.some((t) => t.connectedHere)) show('connect');
})();
