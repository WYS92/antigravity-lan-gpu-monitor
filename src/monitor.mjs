import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import ssh2 from 'ssh2';
import { CredentialStore } from './credentials.mjs';
import { parseSample, sampleCommand } from './metrics.mjs';

const { Client } = ssh2;
const SAMPLE_MS = 5_000;
const IDLE_MS = 60_000;
const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;

class SessionError extends Error {}

function endpoint(ip, port) {
  const input = ip.trim().replace(/^\[([^\]]+)\]$/, '$1');
  const version = isIP(input);
  if (!version || input.includes('%')) throw new Error('请输入有效的 IPv4 或 IPv6 地址。');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口应为 1–65535。');
  const host = version === 6 ? new URL(`http://[${input}]`).hostname : input;
  return { id: `${host}:${port}`, ip: host.replace(/^\[|\]$/g, ''), port };
}

function noteText(note) {
  if (typeof note !== 'string' || note.length > 80 || /[\x00-\x1f\x7f]/.test(note)) {
    throw new Error('备注最多 80 个字符，请勿包含换行。');
  }
  return note.trim();
}

function sshMessage(error) {
  if (error?.level === 'client-authentication') return 'SSH 登录失败，请检查账号、密码和服务器的密码认证设置。';
  if (error?.level === 'client-timeout' || error?.code === 'ETIMEDOUT') return 'SSH 连接超时，请检查内网、IP 和端口。';
  if (error?.code === 'ECONNREFUSED') return '端口拒绝连接，请检查 SSH 服务和端口。';
  if (error?.code === 'EHOSTUNREACH' || error?.code === 'ENETUNREACH') return '无法到达这台机器，请检查内网或 VPN。';
  return 'SSH 连接失败或已中断，请检查网络和 SSH 服务。';
}

function execute(client) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new SessionError('采集超时，SSH 已断开。')), 10_000);
    const finish = (error, output) => {
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(output);
    };
    const onChannel = (error, channel) => {
      if (error) return finish(new Error('SSH 已连接，但服务器拒绝执行采集命令。'));
      let size = 0;
      const chunks = [];
      channel.stderr.resume();
      channel.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 128 * 1024) chunks.push(chunk);
        else finish(new SessionError('采集输出超出限制，SSH 已断开。'));
      });
      channel.on('error', () => finish(new SessionError('采集通道中断，SSH 已断开。')));
      channel.on('close', (code) => {
        if (code) finish(new Error('远端采集命令执行失败。'));
        else finish(null, Buffer.concat(chunks).toString('utf8'));
      });
    };
    try {
      client.exec(sampleCommand, onChannel);
    } catch {
      finish(new SessionError('SSH 连接已中断，请重新登录。'));
    }
  });
}

export class Monitor {
  #machines = new Map();
  #leases;
  #lastOpened = 0;
  #file;
  #credentials;

  constructor(dataDir, credentials = new CredentialStore(dataDir)) {
    this.#credentials = credentials;
    if (dataDir) {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      this.#file = join(dataDir, 'machines.json');
      try {
        const hosts = JSON.parse(readFileSync(this.#file, 'utf8'));
        for (const host of hosts) {
          const machine = endpoint(host.ip, host.port);
          if (FINGERPRINT.test(host.key)) machine.key = host.key;
          if (typeof host.username === 'string') machine.username = host.username;
          if (typeof host.note === 'string') machine.note = host.note;
          if (host.passwordSaved === true) machine.passwordSaved = true;
          this.#machines.set(machine.id, machine);
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error('无法读取已保存的机器列表。', { cause: error });
      }
    }
    this.#leases = setInterval(() => {
      if (Date.now() - this.#lastOpened < IDLE_MS) return;
      for (const machine of this.#machines.values()) {
        if (machine.session || machine.lookup) this.#stop(machine, 'disconnected', '面板长时间未刷新，SSH 已自动断开。');
      }
    }, SAMPLE_MS).unref();
  }

  #save() {
    if (!this.#file) return;
    const hosts = [...this.#machines.values()].map(({ ip, port, key, username, note, passwordSaved }) => ({
      ip, port, key, username, note, passwordSaved,
    }));
    const scratch = `${this.#file}.${process.pid}.tmp`;
    try {
      writeFileSync(scratch, JSON.stringify(hosts, null, 2), { mode: 0o600 });
      renameSync(scratch, this.#file);
    } finally {
      rmSync(scratch, { force: true });
    }
  }

  snapshot() {
    this.#lastOpened = Date.now();
    return {
      machines: [...this.#machines.values()].map((machine) => ({
        id: machine.id, ip: machine.ip, port: machine.port, username: machine.username ?? '',
        note: machine.note ?? '', passwordStorage: machine.sessionPassword ? 'session' : machine.passwordSaved ? 'system' : 'none',
        credentialNotice: machine.credentialNotice ?? '',
        pinned: Boolean(machine.key), fingerprint: machine.candidate ?? '',
        status: machine.status ?? 'disconnected', message: machine.message ?? '',
        metrics: machine.metrics ?? null,
      })),
    };
  }

  async update({ action, id, ip, port, note, username, password, remember, fingerprint }) {
    if (action === 'add') {
      if (typeof ip !== 'string') throw new Error('请输入 IP 地址。');
      const machine = endpoint(ip, port);
      machine.note = noteText(note ?? '');
      if (this.#machines.has(machine.id)) throw new Error('这台机器已经添加。');
      if (this.#machines.size >= 32) throw new Error('最多添加 32 台机器。');
      this.#machines.set(machine.id, machine);
      try { this.#save(); } catch (error) { this.#machines.delete(machine.id); throw error; }
      return this.snapshot();
    }

    const machine = this.#machines.get(id);
    if (!machine) throw new Error('找不到这台机器。');
    if (action === 'edit_note') {
      const previous = machine.note;
      machine.note = noteText(note);
      try { this.#save(); } catch (error) { machine.note = previous; throw error; }
    } else if (action === 'probe') {
      if (!machine.key && !machine.session) this.#start(machine, 'host-key-check');
    } else if (action === 'trust') {
      if (machine.key || !machine.candidate || machine.candidate !== fingerprint) throw new Error('指纹已变化，请重新读取。');
      machine.key = fingerprint;
      try { this.#save(); } catch (error) { delete machine.key; throw error; }
      this.#stop(machine);
    } else if (action === 'connect') {
      if (!machine.key) throw new Error('请先核对并信任 SSH 主机指纹。');
      if (typeof username !== 'string' || !username.trim() || username.length > 128 || /[\x00-\x1f\x7f]/.test(username)) throw new Error('请输入有效的 SSH 登录账号。');
      if (typeof password !== 'string' || !password || password.length > 4096) throw new Error('请输入 SSH 登录密码。');
      if (machine.credentialBusy) throw new Error('正在处理系统凭据，请稍后再试。');
      if (!machine.session && !machine.lookup) this.#start(machine, username.trim(), password, remember === true);
    } else if (action === 'reconnect') {
      if (machine.credentialBusy) throw new Error('正在处理系统凭据，请稍后再试。');
      if (!machine.session && !machine.lookup) this.#reconnect(machine);
    } else if (action === 'disconnect') {
      this.#stop(machine);
    } else if (action === 'forget' || action === 'remove') {
      await this.#forget(machine, action === 'remove');
    } else {
      throw new Error('无法识别的操作。');
    }
    return this.snapshot();
  }

  async #saveLogin(machine, username, password, remember) {
    machine.username = username;
    machine.credentialNotice = '';
    machine.credentialBusy = true;
    try {
      if (remember) {
        const credentials = { username, key: machine.key, password };
        const wasSaved = machine.passwordSaved;
        machine.sessionPassword = credentials;
        machine.passwordSaved = true;
        try {
          // Save the reference first so an interrupted write can still be cleared through settings.
          this.#save();
        } catch (error) {
          machine.passwordSaved = wasSaved;
          throw error;
        }
        try {
          await this.#credentials.save(machine.id, credentials);
          delete machine.sessionPassword;
        } catch {
          machine.passwordSaved = wasSaved;
          machine.credentialNotice = '系统凭据库不可用，密码仅在插件本次运行期间保留。';
          this.#save();
        }
        return;
      } else {
        delete machine.sessionPassword;
        if (machine.passwordSaved) {
          try {
            await this.#credentials.forget(machine.id);
            delete machine.passwordSaved;
          } catch {
            machine.credentialNotice = '无法清除旧密码，请解锁系统凭据库后在机器设置中重试。';
          }
        }
      }
      this.#save();
    } catch {
      machine.credentialNotice = machine.sessionPassword
        ? '无法保存机器配置，密码仅在插件本次运行期间保留。'
        : '无法保存机器配置，请检查插件数据目录。';
    } finally {
      delete machine.credentialBusy;
    }
  }

  #reconnect(machine) {
    if (!machine.key || (!machine.sessionPassword && !machine.passwordSaved)) {
      throw new Error('没有可用的已记住密码，请手动登录。');
    }
    const lookup = {};
    machine.lookup = lookup;
    machine.status = 'connecting';
    machine.message = '';
    const authenticate = async () => {
      try {
        const credentials = machine.sessionPassword ?? await this.#credentials.read(machine.id);
        if (machine.lookup !== lookup) return;
        if (!credentials?.password || typeof credentials.password !== 'string' || credentials.key !== machine.key || credentials.username !== machine.username) {
          this.#stop(machine, 'error', '已记住的密码不可用，请重新输入密码。');
          return;
        }
        delete machine.lookup;
        this.#start(machine, credentials.username, credentials.password);
      } catch {
        if (machine.lookup === lookup) this.#stop(machine, 'error', '无法读取系统凭据，请解锁凭据库或重新输入密码。');
      }
    };
    void authenticate();
  }

  async #forget(machine, remove) {
    if (machine.credentialBusy || machine.lookup) throw new Error('正在处理系统凭据，请稍后再试。');
    if (machine.session) machine.session.remember = undefined;
    machine.credentialBusy = true;
    try {
      if (machine.passwordSaved) {
        try { await this.#credentials.forget(machine.id); }
        catch { throw new Error('无法清除已保存的密码，请解锁系统凭据库后重试。'); }
        delete machine.passwordSaved;
      }
      delete machine.sessionPassword;
      delete machine.credentialNotice;
      if (remove) this.#machines.delete(machine.id);
      try { this.#save(); } catch (error) {
        if (remove) this.#machines.set(machine.id, machine);
        throw error;
      }
      if (remove) this.#stop(machine);
    } finally {
      delete machine.credentialBusy;
    }
  }

  #stop(machine, status = 'disconnected', message = '') {
    const session = machine.session;
    delete machine.session;
    delete machine.lookup;
    machine.metrics = null;
    machine.status = status;
    machine.message = message;
    if (status !== 'unverified') delete machine.candidate;
    if (session) {
      clearTimeout(session.timer);
      session.client.destroy();
    }
  }

  #start(machine, username, password, remember) {
    const client = new Client();
    const session = { client, previousCpu: null, remember };
    const probe = password === undefined;
    let keyError = '';
    delete machine.candidate;
    machine.session = session;
    machine.status = probe ? 'checking' : 'connecting';
    machine.message = '';

    const failed = (error) => {
      if (machine.session !== session) return;
      if (probe && machine.candidate) this.#stop(machine, 'unverified');
      else this.#stop(machine, 'error', keyError || sshMessage(error));
    };
    client.on('error', failed);
    client.once('close', failed);
    if (!probe) {
      client.on('keyboard-interactive', (_name, _instructions, _language, prompts, respond) => {
        const prompt = prompts[0];
        respond(prompts.length === 1 && !prompt.echo && /password|密码/i.test(prompt.prompt) ? [password] : []);
      });
    }
    client.once('ready', () => {
      if (machine.session !== session) return;
      machine.status = 'connected';
      client.removeAllListeners('keyboard-interactive');
      if (session.remember !== undefined) void this.#saveLogin(machine, username, password, session.remember);
      password = undefined;
      void this.#sample(machine, session);
    });
    try {
      client.connect({
        host: machine.ip, port: machine.port, username, password, tryKeyboard: !probe,
        readyTimeout: 12_000, keepaliveInterval: 15_000, keepaliveCountMax: 2,
        hostVerifier(key) {
          const fingerprint = `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
          if (probe) machine.candidate = fingerprint;
          if (machine.key && machine.key === fingerprint) return true;
          keyError = 'SSH 主机指纹已变化，已阻止登录。';
          return false;
        },
      });
    } catch (error) {
      failed(error);
    }
  }

  async #sample(machine, session) {
    try {
      const output = await execute(session.client);
      if (machine.session !== session) return;
      const result = parseSample(output, session.previousCpu);
      session.previousCpu = result.cpu;
      machine.metrics = result.metrics;
      machine.message = '';
    } catch (error) {
      if (machine.session !== session) return;
      if (error instanceof SessionError) {
        this.#stop(machine, 'error', error.message);
        return;
      }
      machine.metrics = null;
      session.previousCpu = null;
      machine.message = error.message;
    }
    session.timer = setTimeout(() => void this.#sample(machine, session), SAMPLE_MS);
  }

  close() {
    clearInterval(this.#leases);
    for (const machine of this.#machines.values()) this.#stop(machine);
  }
}
