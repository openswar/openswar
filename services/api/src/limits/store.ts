// SPDX-License-Identifier: AGPL-3.0-or-later
// Counters behind rate limits, concurrency caps and quotas.
//
// Valkey (or Redis) shares them across API replicas; the in-memory store serves single-instance
// installs and tests. Every operation is a single atomic step so replicas never race.
import { Valkey } from "iovalkey";

export interface LimitStore {
  readonly kind: string;
  /** Counts a hit in a fixed window; returns the count so far and ms until the window ends. */
  hit(key: string, windowMs: number): Promise<{ count: number; resetMs: number }>;
  /**
   * Takes one of `limit` slots, held by `id` for at most `leaseMs` (so a crashed replica's
   * slots free themselves). Returns false when every slot is taken.
   */
  acquire(key: string, id: string, limit: number, leaseMs: number): Promise<boolean>;
  release(key: string, id: string): Promise<void>;
  /**
   * Adds to a counter that expires `ttlMs` after its first write; returns the new total.
   * With `ifExists`, a missing counter stays missing (returns null).
   */
  add(key: string, amount: number, ttlMs: number, ifExists?: boolean): Promise<number | null>;
  /** The counter's value, or null when it does not exist (expired or never written). */
  get(key: string): Promise<number | null>;
  /** Creates the counter with `value` unless it exists; returns the value it now holds. */
  seed(key: string, value: number, ttlMs: number): Promise<number>;
  /** Stores a string for `ttlMs` (single-use tokens). */
  put(key: string, value: string, ttlMs: number): Promise<void>;
  /** Returns a stored string and deletes it in the same step, so only one caller gets it. */
  take(key: string): Promise<string | null>;
  close(): Promise<void>;
}

export class MemoryLimitStore implements LimitStore {
  readonly kind = "memory";
  private counters = new Map<string, { value: number; expires: number }>();
  private slots = new Map<string, Map<string, number>>();
  private values = new Map<string, { value: string; expires: number }>();

  constructor(private now: () => number = Date.now) {}

  private live(key: string) {
    const entry = this.counters.get(key);
    if (entry && entry.expires <= this.now()) {
      this.counters.delete(key);
      return undefined;
    }
    return entry;
  }

  async hit(key: string, windowMs: number) {
    const now = this.now();
    let entry = this.live(key);
    if (!entry) {
      entry = { value: 0, expires: now + windowMs };
      this.counters.set(key, entry);
    }
    entry.value += 1;
    return { count: entry.value, resetMs: entry.expires - now };
  }

  async acquire(key: string, id: string, limit: number, leaseMs: number) {
    const now = this.now();
    let held = this.slots.get(key);
    if (!held) {
      held = new Map();
      this.slots.set(key, held);
    }
    for (const [holder, expires] of held) if (expires <= now) held.delete(holder);
    if (held.size >= limit) return false;
    held.set(id, now + leaseMs);
    return true;
  }

  async release(key: string, id: string) {
    const held = this.slots.get(key);
    held?.delete(id);
    if (held?.size === 0) this.slots.delete(key);
  }

  async add(key: string, amount: number, ttlMs: number, ifExists = false) {
    let entry = this.live(key);
    if (!entry) {
      if (ifExists) return null;
      entry = { value: 0, expires: this.now() + ttlMs };
      this.counters.set(key, entry);
    }
    entry.value += amount;
    return entry.value;
  }

  async get(key: string) {
    return this.live(key)?.value ?? null;
  }

  async seed(key: string, value: number, ttlMs: number) {
    const entry = this.live(key);
    if (entry) return entry.value;
    this.counters.set(key, { value, expires: this.now() + ttlMs });
    return value;
  }

  async put(key: string, value: string, ttlMs: number) {
    const now = this.now();
    for (const [k, v] of this.values) if (v.expires <= now) this.values.delete(k);
    this.values.set(key, { value, expires: now + ttlMs });
  }

  async take(key: string) {
    const entry = this.values.get(key);
    this.values.delete(key);
    return entry && entry.expires > this.now() ? entry.value : null;
  }

  async close() {}
}

// KEYS[1] = window counter; ARGV[1] = window ms.
const HIT = `
local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local ttl = redis.call('PTTL', KEYS[1])
return {n, ttl}`;

// KEYS[1] = sorted set of holders scored by lease expiry; ARGV = now, id, limit, lease ms.
const ACQUIRE = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
redis.call('ZADD', KEYS[1], tonumber(ARGV[1]) + tonumber(ARGV[4]), ARGV[2])
redis.call('PEXPIRE', KEYS[1], ARGV[4])
return 1`;

// KEYS[1] = counter; ARGV = amount, ttl ms, if-exists flag.
const ADD = `
if ARGV[3] == '1' and redis.call('EXISTS', KEYS[1]) == 0 then return false end
local v = redis.call('INCRBYFLOAT', KEYS[1], ARGV[1])
if redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return v`;

export class ValkeyLimitStore implements LimitStore {
  readonly kind = "valkey";

  private constructor(
    private client: Valkey,
    private prefix: string,
  ) {}

  /** Connects and pings, so a wrong URL fails at startup instead of on the first request. */
  static async connect(url: string, prefix = "swar:limits:"): Promise<ValkeyLimitStore> {
    const client = new Valkey(url, { lazyConnect: true, maxRetriesPerRequest: 2 });
    await client.connect();
    await client.ping();
    return new ValkeyLimitStore(client, prefix);
  }

  async hit(key: string, windowMs: number) {
    const [count, ttl] = (await this.client.eval(HIT, 1, this.prefix + key, windowMs)) as [
      number,
      number,
    ];
    return { count, resetMs: ttl > 0 ? ttl : windowMs };
  }

  async acquire(key: string, id: string, limit: number, leaseMs: number) {
    const ok = await this.client.eval(
      ACQUIRE,
      1,
      this.prefix + key,
      Date.now(),
      id,
      limit,
      leaseMs,
    );
    return ok === 1;
  }

  async release(key: string, id: string) {
    await this.client.zrem(this.prefix + key, id);
  }

  async add(key: string, amount: number, ttlMs: number, ifExists = false) {
    const v = await this.client.eval(ADD, 1, this.prefix + key, amount, ttlMs, ifExists ? 1 : 0);
    return v === null ? null : Number(v);
  }

  async get(key: string) {
    const v = await this.client.get(this.prefix + key);
    return v === null ? null : Number(v);
  }

  async seed(key: string, value: number, ttlMs: number) {
    const k = this.prefix + key;
    await this.client.set(k, value, "PX", ttlMs, "NX");
    return Number((await this.client.get(k)) ?? value);
  }

  async put(key: string, value: string, ttlMs: number) {
    await this.client.set(this.prefix + key, value, "PX", ttlMs);
  }

  async take(key: string) {
    return this.client.getdel(this.prefix + key);
  }

  async close() {
    await this.client.quit();
  }
}
