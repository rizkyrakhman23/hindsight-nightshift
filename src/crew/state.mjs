import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const JOB_STATUSES = ['claimed', 'fixed', 'merged', 'rejected', 'needs-person'];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class NightState {
  constructor(filePath) {
    this.filePath = filePath;
    this.recovered = false;
    this._jobs = {};
    this.load();
  }

  load() {
    this.recovered = false;
    this._jobs = {};
    if (!existsSync(this.filePath)) return this;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (!isPlainObject(parsed) || !isPlainObject(parsed.jobs)) throw new TypeError('invalid state file');
      this._jobs = { ...parsed.jobs };
    } catch {
      this._jobs = {};
      this.recovered = true;
    }
    return this;
  }

  jobStatus(key) {
    const entry = this._jobs[key];
    return isPlainObject(entry) ? entry.status : undefined;
  }

  claim(key) {
    if (this.jobStatus(key) !== undefined) return false;
    this.set(key, 'claimed');
    return true;
  }

  set(key, status, extra = {}) {
    const previous = isPlainObject(this._jobs[key]) ? this._jobs[key] : {};
    this._jobs[key] = { ...previous, status, ...extra };
    this._save();
    return this._jobs[key];
  }

  all() {
    return { ...this._jobs };
  }

  counts() {
    const out = Object.fromEntries(JOB_STATUSES.map((status) => [status, 0]));
    for (const entry of Object.values(this._jobs)) {
      const status = isPlainObject(entry) ? entry.status : undefined;
      if (typeof status !== 'string') continue;
      out[status] = (out[status] ?? 0) + 1;
    }
    return out;
  }

  _save() {
    mkdirSync(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ jobs: this._jobs }, null, 2)}\n`);
    renameSync(tmp, this.filePath);
  }
}