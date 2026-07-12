// Property Inspector for the Edge Host Switch action.
// A list of edge agents (alias / agent URL / MDI icon) with an inline icon
// picker (window.MDI_LITE), plus display options. Settings are sent as a
// structured object so `hosts` arrives as a real array.

const MDI = (typeof window !== 'undefined' && window.MDI_LITE) || {};

let state = { theme: 'dark', metric: 'rate', window: 300, hosts: [] };
let pickerTarget = null;   // host index

function iconSvg(name, px) {
  px = px || 18;
  const d = MDI[name];
  if (!d) return `<span style="display:inline-block;width:${px}px;height:${px}px;border:1px dashed #6b6b6b;border-radius:3px"></span>`;
  return `<svg viewBox="0 0 24 24" width="${px}" height="${px}"><path d="${d}"></path></svg>`;
}
function refreshIconBtn(btn, name) {
  if (!btn) return;
  btn.title = name || 'pick icon';
  btn.innerHTML = iconSvg(name, 18);
}

// --- host rows ---------------------------------------------------------------
function makeRow(host, i) {
  const row = document.createElement('div');
  row.className = 'hostrow';

  const alias = document.createElement('input');
  alias.type = 'text'; alias.placeholder = 'alias'; alias.value = host.alias || '';
  const url = document.createElement('input');
  url.type = 'text'; url.placeholder = 'http://100.x.y.z:9891'; url.value = host.url || '';
  const iconBtn = document.createElement('button');
  iconBtn.type = 'button'; iconBtn.className = 'iconbtn';
  refreshIconBtn(iconBtn, host.icon || 'server');
  const del = document.createElement('button');
  del.type = 'button'; del.className = 'h-del'; del.textContent = '✕'; del.title = 'Remove agent';

  alias.addEventListener('input', () => { state.hosts[i].alias = alias.value; saveDebounced(); });
  url.addEventListener('input', () => { state.hosts[i].url = url.value; saveDebounced(); });
  iconBtn.addEventListener('click', () => openPicker(i));
  del.addEventListener('click', () => { state.hosts.splice(i, 1); renderHosts(); saveNow(); });

  row.append(alias, url, iconBtn, del);
  return row;
}
function renderHosts() {
  const list = document.querySelector('#hostlist');
  list.innerHTML = '';
  state.hosts.forEach((h, i) => list.appendChild(makeRow(h, i)));
}

// --- inline icon picker ------------------------------------------------------
function openPicker(i) {
  pickerTarget = i;
  const label = (state.hosts[i] && state.hosts[i].alias) || `agent ${i + 1}`;
  document.querySelector('#iconpanel-title').textContent = `Icon for: ${label}`;
  const search = document.querySelector('#iconsearch');
  search.value = '';
  buildGrid('');
  const panel = document.querySelector('#iconpanel');
  panel.classList.remove('hidden');
  panel.scrollIntoView({ block: 'nearest' });
  search.focus();
}
function closePicker() { document.querySelector('#iconpanel').classList.add('hidden'); pickerTarget = null; }
function buildGrid(filter) {
  const grid = document.querySelector('#icongrid');
  grid.innerHTML = '';
  const f = (filter || '').toLowerCase().trim();
  const sel = (typeof pickerTarget === 'number' && state.hosts[pickerTarget]) ? state.hosts[pickerTarget].icon : '';
  Object.keys(MDI).filter((n) => !f || n.includes(f)).forEach((name) => {
    const cell = document.createElement('div');
    cell.className = 'ic' + (name === sel ? ' sel' : '');
    cell.title = name;
    cell.innerHTML = iconSvg(name, 22);
    cell.addEventListener('click', () => chooseIcon(name));
    grid.appendChild(cell);
  });
}
function chooseIcon(name) {
  if (typeof pickerTarget === 'number' && state.hosts[pickerTarget]) state.hosts[pickerTarget].icon = name;
  renderHosts();
  closePicker();
  saveNow();
}

// --- save / load -------------------------------------------------------------
function buildSettings() {
  return {
    theme: document.querySelector('#theme').value === 'light' ? 'light' : 'dark',
    metric: document.querySelector('#metric').value === 'total' ? 'total' : 'rate',
    window: parseInt(document.querySelector('#window').value, 10) || 300,
    hosts: state.hosts.map((h) => ({
      alias: (h.alias || '').trim(),
      url: (h.url || '').trim(),
      icon: h.icon || 'server',
    })),
  };
}
function saveNow() {
  const s = buildSettings();
  state.theme = s.theme; state.metric = s.metric; state.window = s.window;
  $UD.sendParamFromPlugin(s);
}
const saveDebounced = (typeof Utils !== 'undefined' && Utils.debounce) ? Utils.debounce(saveNow) : saveNow;

function load(p) {
  p = p || {};
  state.theme = p.theme === 'light' ? 'light' : 'dark';
  state.metric = p.metric === 'total' ? 'total' : 'rate';
  state.window = parseInt(p.window, 10) || 300;
  state.hosts = Array.isArray(p.hosts)
    ? p.hosts.map((h) => ({ alias: h.alias || '', url: h.url || '', icon: h.icon || 'server' }))
    : [];
  document.querySelector('#theme').value = state.theme;
  document.querySelector('#metric').value = state.metric;
  document.querySelector('#window').value = String(state.window);
  renderHosts();
}

// --- wire up -----------------------------------------------------------------
$UD.connect();
$UD.onConnected(() => {
  document.querySelector('.uspi-wrapper').classList.remove('hidden');
  renderHosts();
  document.querySelector('#addhost').addEventListener('click', () => {
    state.hosts.push({ alias: '', url: '', icon: 'server' });
    renderHosts();
  });
  document.querySelector('#metric').addEventListener('change', saveNow);
  document.querySelector('#window').addEventListener('change', saveNow);
  document.querySelector('#theme').addEventListener('change', saveNow);
  document.querySelector('#iconclose').addEventListener('click', closePicker);
  document.querySelector('#iconsearch').addEventListener('input', (e) => buildGrid(e.target.value));
});

$UD.onAdd((jsn) => { if (jsn && jsn.param) load(jsn.param); });
$UD.onParamFromApp((jsn) => { if (jsn && jsn.param) load(jsn.param); });
$UD.onDidReceiveSettings((jsn) => { if (jsn && (jsn.param || jsn.settings)) load(jsn.param || jsn.settings); });
