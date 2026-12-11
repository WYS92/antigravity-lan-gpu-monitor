import { createHash } from 'node:crypto';
import { platform } from 'node:process';
import { resolve } from 'node:path';

const service = 'Antigravity LAN GPU Monitor';

export class CredentialStore {
  #scope;

  constructor(dataDir) {
    this.#scope = dataDir ? resolve(dataDir) : '';
  }

  #entry(id) {
    if (!this.#scope) throw new Error('插件数据目录不可用。');
    const { AsyncEntry } = require('./keyring/index.cjs');
    const account = createHash('sha256').update(this.#scope).update('\0').update(id).digest('hex');
    const options = platform === 'linux' ? { linux: { store: 'secret-service' } } : undefined;
    return new AsyncEntry(service, account, options);
  }

  async read(id) {
    const payload = await this.#entry(id).getPassword();
    return payload == null ? null : JSON.parse(payload);
  }

  async save(id, credentials) {
    await this.#entry(id).setPassword(JSON.stringify(credentials));
  }

  async forget(id) {
    await this.#entry(id).deletePassword();
  }
}
