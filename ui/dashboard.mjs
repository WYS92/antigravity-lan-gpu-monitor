import { App, applyDocumentTheme } from '@modelcontextprotocol/ext-apps';

const $ = (id) => document.getElementById(id);
const app = new App({ name: 'lan-gpu-monitor', version: '1.1.0' }, {}, { autoResize: false });
const addForm = $('add-machine');
const addButton = addForm.querySelector('button');
const login = $('login');
const removeDialog = $('remove-dialog');
const settings = $('settings');
const machineList = $('machines');
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const statusText = {
  disconnected: 'SSH 未连接', checking: '正在检查 SSH', unverified: '待确认指纹',
  connecting: 'SSH 登录中', connected: 'SSH 已连接', error: 'SSH 连接失败',
};
let machines = [];
let loginId;
let settingsId;
let removeId;
let ready = false;
let running = false;
let timer;
let revision = 0;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function report(message, error = false) {
  const notice = $('notice');
  if (notice.textContent !== message) notice.textContent = message;
  notice.classList.toggle('error', error);
  notice.hidden = !message;
}

function loginError(message = '') {
  $('login-error').textContent = message;
  $('login-error').hidden = !message;
}

function settingsError(message = '') {
  $('settings-error').textContent = message;
  $('settings-error').hidden = !message;
}

function isActive(machine) {
  return ['checking', 'connecting', 'connected'].includes(machine.status);
}

function metric(label, value, percent) {
  const box = element('div', 'metric');
  const reading = element('div', 'reading');
  reading.append(element('span', '', label), element('span', 'value', value));
  box.append(reading);
  if (percent !== null) {
    const bar = element('progress');
    bar.max = 100;
    bar.value = percent;
    bar.setAttribute('aria-label', label);
    box.append(bar);
  }
  return box;
}

function machineCard(machine) {
  const card = element('section', 'machine');
  const header = element('header', 'machine-top');
  const identity = element('div', 'identity');
  const actions = element('div', 'actions');
  const active = isActive(machine);
  const hasPassword = machine.passwordStorage !== 'none';
  const machineName = machine.note || machine.id;
  const name = element('div');
  name.append(element('h2', machine.note ? '' : 'mono', machineName));
  if (machine.note) name.append(element('p', 'mono subdued address', machine.id));
  identity.append(name, element('span', `status ${machine.status}`, statusText[machine.status]));
  const connection = active ? ['disconnect', '断开'] : hasPassword ? ['reconnect', '重连'] : ['login', '登录'];
  for (const [action, label] of [connection, ['settings', '设置'], ['remove', '移除']]) {
    const button = element('button', 'secondary', label);
    button.type = 'button';
    button.dataset.action = action;
    button.dataset.id = machine.id;
    button.setAttribute('aria-label', `${label} ${machineName}`);
    actions.append(button);
  }
  header.append(identity, actions);
  card.append(header);
  if (machine.message) card.append(element('p', 'notice', machine.message));
  if (machine.credentialNotice) card.append(element('p', 'notice', machine.credentialNotice));
  else if (hasPassword) card.append(element('p', 'subdued', machine.passwordStorage === 'system' ? '密码已保存在系统凭据库' : '密码已在本次运行中记住'));

  const data = machine.metrics;
  if (!data) {
    if (machine.status === 'connected' && !machine.message) card.append(element('p', 'notice', '正在采集指标…'));
    return card;
  }
  const metrics = element('div', 'metrics');
  const cpu = data.cpuPercent;
  const cpuValue = cpu === null ? (data.cpuAvailable ? '采样中' : '不可用') : `${cpu}%`;
  metrics.append(metric('CPU 平均使用率', cpuValue, cpu));
  if (data.gpuMessage) metrics.append(element('p', 'subdued', data.gpuMessage));
  if (data.gpus.length) {
    const gpuList = element('div', 'gpu-list');
    for (const gpu of data.gpus) {
      const box = element('div', 'gpu');
      const memory = gpu.used !== null && gpu.total > 0 ? Math.min(100, Math.round(gpu.used / gpu.total * 100)) : null;
      const memoryValue = memory === null ? '不可用' : `${gpu.used} / ${gpu.total} MiB · ${memory}%`;
      const utilization = gpu.utilization === null ? '不可用' : `${gpu.utilization}%`;
      box.append(element('h3', '', `GPU ${gpu.index} · ${gpu.name}`), metric('显存', memoryValue, memory), metric('GPU 利用率', utilization, gpu.utilization));
      gpuList.append(box);
    }
    metrics.append(gpuList);
  }
  metrics.append(element('p', 'subdued', `采样时间 ${timeFormat.format(data.sampledAt)}`));
  card.append(metrics);
  return card;
}

function renderLogin() {
  if (!login.open) return;
  const machine = machines.find(({ id }) => id === loginId);
  if (!machine) { login.close(); return; }
  const needsTrust = !machine.pinned;
  const fingerprint = needsTrust && machine.status === 'unverified' ? machine.fingerprint : '';
  $('verification').hidden = !needsTrust;
  $('fingerprint').hidden = !fingerprint;
  $('fingerprint').textContent = fingerprint;
  $('key-status').textContent = fingerprint
    ? '首次连接，请与管理员提供的 SSH 主机指纹核对。确认一致后继续。'
    : machine.message || '正在获取 SSH 主机指纹…';
  $('trust-key').hidden = !fingerprint;
  $('retry-key').hidden = !needsTrust || machine.status !== 'error';
  $('login-fields').hidden = needsTrust;
  $('connect').hidden = needsTrust;
}

function renderSettings() {
  if (!settings.open) return;
  const machine = machines.find(({ id }) => id === settingsId);
  if (!machine) { settings.close(); return; }
  $('forget-password').hidden = machine.passwordStorage === 'none';
  $('change-login').hidden = !machine.pinned || isActive(machine);
}

function render(next) {
  if (JSON.stringify(next) !== JSON.stringify(machines)) {
    const focused = document.activeElement?.dataset;
    machines = next;
    machineList.replaceChildren(...machines.map(machineCard));
    if (focused?.id) {
      [...machineList.querySelectorAll('button')].find((button) => button.dataset.id === focused.id && button.dataset.action === focused.action)?.focus({ preventScroll: true });
    }
  }
  report(machines.length ? '' : '还没有机器。输入内网 IP 和 SSH 端口即可添加。');
  renderLogin();
  renderSettings();
}

async function tool(name, args) {
  const response = await app.callServerTool({ name, arguments: args });
  if (response.isError) throw new Error(response.content[0]?.text ?? '操作失败。');
  if (!Array.isArray(response.structuredContent?.machines)) throw new Error('无法读取监控服务返回的数据。');
  return response.structuredContent.machines;
}

async function refresh() {
  if (!ready || running || document.hidden) return;
  const current = revision;
  try {
    const next = await tool('dashboard_state', {});
    if (current === revision) render(next);
  } catch (error) {
    if (current === revision) report(`刷新失败。${error.message}`, true);
  }
}

async function update(args) {
  if (running) throw new Error('正在处理上一项操作，请稍后重试。');
  running = true;
  revision += 1;
  try { render(await tool('dashboard_update', args)); }
  finally { running = false; }
}

async function showLogin(id) {
  const machine = machines.find((item) => item.id === id);
  if (!machine) return;
  loginId = id;
  $('login-address').textContent = id;
  $('username').value = machine.username;
  $('password').value = '';
  $('remember').checked = machine.passwordStorage !== 'none';
  loginError();
  login.showModal();
  renderLogin();
  if (machine.pinned) $('username').focus();
  else if (machine.status !== 'unverified') await update({ action: 'probe', id });
}

// MCP host iframes can block native form submission. Keep input validation and Enter support locally.
function bindForm(form, button, submit) {
  form.addEventListener('submit', (event) => event.preventDefault());
  form.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    button.click();
  });
  button.addEventListener('click', () => {
    if (!button.hidden && form.reportValidity()) void submit();
  });
}

bindForm(addForm, addButton, async () => {
  const ip = $('ip').value.trim();
  const port = Number($('port').value);
  const note = $('machine-note').value.trim();
  const existing = new Set(machines.map(({ id }) => id));
  addButton.disabled = true;
  try {
    await update({ action: 'add', ip, port, note });
    $('ip').value = '';
    $('machine-note').value = '';
    const added = machines.find(({ id }) => !existing.has(id));
    if (added) await showLogin(added.id);
  } catch (error) {
    if (login.open) loginError(error.message);
    else report(error.message, true);
  } finally { addButton.disabled = false; }
});

machineList.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  try {
    if (action === 'login') await showLogin(id);
    else if (action === 'settings') {
      const machine = machines.find((item) => item.id === id);
      settingsId = id;
      $('settings-address').textContent = id;
      $('edit-note').value = machine.note;
      settingsError();
      settings.showModal();
      renderSettings();
    } else if (action === 'remove') {
      removeId = id;
      removeDialog.returnValue = '';
      $('remove-address').textContent = id;
      removeDialog.showModal();
    } else await update({ action, id });
  } catch (error) {
    if (login.open) loginError(error.message);
    else report(error.message, true);
  }
});

$('cancel-settings').addEventListener('click', () => settings.close());
$('change-login').addEventListener('click', async () => {
  settings.close();
  try { await showLogin(settingsId); }
  catch (error) { loginError(error.message); }
});
$('forget-password').addEventListener('click', async () => {
  settingsError();
  try { await update({ action: 'forget', id: settingsId }); }
  catch (error) { settingsError(error.message); }
});
bindForm($('machine-settings'), $('save-note'), async () => {
  settingsError();
  try {
    await update({ action: 'edit_note', id: settingsId, note: $('edit-note').value });
    settings.close();
  } catch (error) { settingsError(error.message); }
});

$('cancel-remove').addEventListener('click', () => removeDialog.close('cancel'));
$('confirm-remove').addEventListener('click', () => removeDialog.close('remove'));
removeDialog.addEventListener('close', async () => {
  if (removeDialog.returnValue !== 'remove') return;
  try { await update({ action: 'remove', id: removeId }); }
  catch (error) { report(error.message, true); }
});

$('cancel').addEventListener('click', () => login.close());
login.addEventListener('close', () => { $('password').value = ''; });
$('retry-key').addEventListener('click', async () => {
  loginError();
  try { await update({ action: 'probe', id: loginId }); }
  catch (error) { loginError(error.message); }
});
$('trust-key').addEventListener('click', async () => {
  loginError();
  try {
    await update({ action: 'trust', id: loginId, fingerprint: $('fingerprint').textContent });
    $('username').focus();
  } catch (error) { loginError(error.message); }
});
bindForm($('credentials'), $('connect'), async () => {
  loginError();
  $('connect').disabled = true;
  try {
    await update({
      action: 'connect', id: loginId, username: $('username').value,
      password: $('password').value, remember: $('remember').checked,
    });
    login.close();
  } catch (error) { loginError(error.message); }
  finally { $('connect').disabled = false; $('password').value = ''; }
});

app.onhostcontextchanged = ({ theme }) => { if (theme) applyDocumentTheme(theme); };
app.onteardown = () => { ready = false; clearInterval(timer); return {}; };
document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
app.connect().then(async () => {
  const theme = app.getHostContext()?.theme;
  if (theme) applyDocumentTheme(theme);
  ready = true;
  addButton.disabled = false;
  await refresh();
  if (ready) timer = setInterval(refresh, 5000);
}).catch(() => report('无法连接 Antigravity 监控插件。请关闭面板后重新打开。', true));
