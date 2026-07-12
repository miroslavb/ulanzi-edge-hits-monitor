// Property Inspector for the Edge Hits Tile action.
// Picks the window (seconds), theme, refresh and the agent address.

const DEFAULT_AGENT = 'http://127.0.0.1:9891';

function buildSettings() {
  return {
    metric: document.querySelector('#metric').value === 'total' ? 'total' : 'rate',
    window: parseInt(document.querySelector('#window').value, 10) || 300,
    theme: document.querySelector('#theme').value === 'light' ? 'light' : 'dark',
    refresh: parseInt(document.querySelector('#refresh').value, 10) || 3000,
    agentUrl: (document.querySelector('#agentUrl').value || '').trim(),
  };
}
function saveNow() { $UD.sendParamFromPlugin(buildSettings()); }
const saveDebounced = (typeof Utils !== 'undefined' && Utils.debounce) ? Utils.debounce(saveNow) : saveNow;

function load(p) {
  p = p || {};
  document.querySelector('#metric').value = p.metric === 'total' ? 'total' : 'rate';
  document.querySelector('#window').value = String(p.window || 300);
  document.querySelector('#theme').value = p.theme === 'light' ? 'light' : 'dark';
  document.querySelector('#refresh').value = String(p.refresh || 3000);
  document.querySelector('#agentUrl').value = p.agentUrl || DEFAULT_AGENT;
}

$UD.connect();

$UD.onConnected(() => {
  document.querySelector('.uspi-wrapper').classList.remove('hidden');
  if (!document.querySelector('#agentUrl').value) document.querySelector('#agentUrl').value = DEFAULT_AGENT;
  document.querySelector('#metric').addEventListener('change', saveNow);
  document.querySelector('#window').addEventListener('change', saveNow);
  document.querySelector('#theme').addEventListener('change', saveNow);
  document.querySelector('#refresh').addEventListener('change', saveNow);
  document.querySelector('#agentUrl').addEventListener('input', saveDebounced);
});

// The plugin persists runtime tap/hold changes back to us — reflect them live.
$UD.onAdd((jsn) => { if (jsn && jsn.param) load(jsn.param); });
$UD.onParamFromApp((jsn) => { if (jsn && jsn.param) load(jsn.param); });
$UD.onDidReceiveSettings((jsn) => { if (jsn && (jsn.param || jsn.settings)) load(jsn.param || jsn.settings); });
