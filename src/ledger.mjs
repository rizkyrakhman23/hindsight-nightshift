import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';

export const ZERO_HASH = '0'.repeat(64);

// Locale-independent on purpose: the hash of an entry must be the same on every machine.
function byCodeUnit(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function canonicalJson(value) {
  if (value === undefined || typeof value === 'bigint') return String(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value === null) return 'null';
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort(byCodeUnit);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function assert(condition, message) {
  if (!condition) throw new TypeError(message);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function entryHash(entry) {
  return sha256(canonicalJson({ seq: entry.seq, at: entry.at, kind: entry.kind, claim: entry.claim, evidence: entry.evidence, prev: entry.prev }));
}

function parseEntry(line) {
  try {
    const entry = JSON.parse(line);
    if (!isPlainObject(entry)) return null;
    return entry;
  } catch {
    return null;
  }
}

export class Ledger {
  constructor(filePath) {
    this.filePath = filePath;
    this._entries = [];
    this.tornTail = null;
    mkdirSync(dirname(filePath), { recursive: true });
    this.reload();
  }

  reload() {
    this._entries = [];
    this.tornTail = null;
    if (!existsSync(this.filePath)) return;
    const lines = readFileSync(this.filePath, 'utf8').split('\n');
    for (const line of lines) {
      if (line.trim() === '') continue;
      const entry = parseEntry(line);
      if (entry === null) {
        this.tornTail = line;
        break;
      }
      this._entries.push(entry);
    }
  }

  append({ kind, claim, evidence, at } = {}) {
    assert(typeof kind === 'string' && kind.length > 0, 'kind must be a non-empty string');
    assert(typeof claim === 'string', 'claim must be a string');
    assert(isPlainObject(evidence), 'evidence must be a plain object');
    assert(typeof at === 'string' || at === undefined, 'at must be an ISO timestamp string');
    if (at !== undefined) assert(!Number.isNaN(Date.parse(at)), 'at must be an ISO timestamp string');
    const timestamp = at === undefined ? new Date().toISOString() : at;
    const seq = this._entries.length + 1;
    const prev = seq === 1 ? ZERO_HASH : this._entries[this._entries.length - 1].hash;
    const entry = { seq, at: timestamp, kind, claim, evidence, prev };
    entry.hash = entryHash(entry);
    if (this.tornTail !== null) appendFileSync(this.filePath, '\n');
    appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`);
    this._entries.push(entry);
    this.tornTail = null;
    return entry;
  }

  entries() {
    return [...this._entries];
  }

  head() {
    if (this._entries.length === 0) return ZERO_HASH;
    return this._entries[this._entries.length - 1].hash;
  }
}

export function verifyChain(entries) {
  let prev = ZERO_HASH;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry.seq !== index + 1) {
      return { ok: false, brokenAt: entry.seq, reason: `expected seq ${index + 1}, got ${entry.seq}` };
    }
    if (entry.prev !== prev) {
      return { ok: false, brokenAt: entry.seq, reason: 'prev does not match previous entry hash' };
    }
    if (entry.hash !== entryHash(entry)) {
      return { ok: false, brokenAt: entry.seq, reason: 'hash does not match recomputed value' };
    }
    prev = entry.hash;
  }
  return { ok: true, length: entries.length };
}
