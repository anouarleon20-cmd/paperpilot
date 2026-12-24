// Accounts and sessions. Passwords use scrypt (N=2^15, r=8, p=1) with a
// per-user salt; session tokens are random and stored only as SHA-256 hashes,
// so a leaked database cannot be replayed as logins.

import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { User } from "../shared/types.ts";
import type { Db } from "./db.ts";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const PARAMS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SESSION_DAYS = 30;
export const SESSION_COOKIE = "pp_session";

export class AuthError extends Error {}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, PARAMS);
  return `scrypt$${PARAMS.N}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !key) return false;
  const expected = Buffer.from(key, "base64");
  const actual = await scrypt(password, Buffer.from(salt, "base64"), expected.length, { ...PARAMS, N: Number(n) });
  return timingSafeEqual(actual, expected);
}

// A real hash to compare against when the email is unknown, so response time
// does not reveal which emails have accounts.
let dummyHash: Promise<string> | null = null;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function validateCredentials(email: unknown, password: unknown, name?: unknown): { email: string; password: string; name: string } {
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || email.length > 200) throw new AuthError("Enter a valid email address.");
  if (typeof password !== "string" || password.length < 10) throw new AuthError("Use a password of at least 10 characters.");
  if (password.length > 200) throw new AuthError("That password is too long.");
  const n = typeof name === "string" ? name.trim().slice(0, 80) : "";
  return { email: email.trim().toLowerCase(), password, name: n };
}

interface UserRow {
  id: number;
  email: string;
  name: string;
  password_hash: string;
  created_at: string;
}

const toUser = (r: UserRow): User => ({ id: r.id, email: r.email, name: r.name, createdAt: r.created_at });

export class Auth {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async register(emailIn: unknown, passwordIn: unknown, nameIn?: unknown): Promise<User> {
    const { email, password, name } = validateCredentials(emailIn, passwordIn, nameIn);
    if (this.db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) throw new AuthError("An account with that email already exists.");
    const hash = await hashPassword(password);
    const { lastInsertRowid } = this.db.prepare("INSERT INTO users (email, name, password_hash) VALUES (?, ?, ?)").run(email, name || email.split("@")[0]!, hash);
    return this.getUser(Number(lastInsertRowid))!;
  }

  async login(emailIn: unknown, passwordIn: unknown): Promise<User> {
    const email = typeof emailIn === "string" ? emailIn.trim().toLowerCase() : "";
    const password = typeof passwordIn === "string" ? passwordIn : "";
    const row = this.db.prepare("SELECT * FROM users WHERE email = ?").get(email) as UserRow | undefined;
    if (!row) {
      dummyHash ??= hashPassword("not-a-real-password");
      await verifyPassword(password, await dummyHash);
      throw new AuthError("Wrong email or password.");
    }
    if (!(await verifyPassword(password, row.password_hash))) throw new AuthError("Wrong email or password.");
    return toUser(row);
  }

  getUser(id: number): User | null {
    const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
    return row ? toUser(row) : null;
  }

  createSession(userId: number): { token: string; expires: Date } {
    const token = randomBytes(32).toString("base64url");
    const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
    this.db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(sha256(token), userId, expires.toISOString());
    return { token, expires };
  }

  userForToken(token: string | undefined): User | null {
    if (!token) return null;
    const row = this.db
      .prepare("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?")
      .get(sha256(token), new Date().toISOString()) as UserRow | undefined;
    return row ? toUser(row) : null;
  }

  destroySession(token: string | undefined): void {
    if (token) this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  }

  async changePassword(userId: number, current: unknown, next: unknown): Promise<void> {
    const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as unknown as UserRow;
    if (!(await verifyPassword(String(current ?? ""), row.password_hash))) throw new AuthError("Your current password is not correct.");
    const { password } = validateCredentials(row.email, next);
    this.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(await hashPassword(password), userId);
    // Sign out everywhere else.
    this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
  }

  deleteUser(userId: number): void {
    this.db.prepare("DELETE FROM users WHERE id = ?").run(userId);
  }
}

/** Fixed-window limiter keyed by IP and email, for sign-in attempts. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; reset: number }>();
  private readonly max: number;
  private readonly windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  /** Returns seconds to wait, or 0 when allowed. */
  check(key: string, now = Date.now()): number {
    const entry = this.hits.get(key);
    if (!entry || entry.reset <= now) {
      this.hits.set(key, { count: 1, reset: now + this.windowMs });
      if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
      return 0;
    }
    entry.count++;
    return entry.count > this.max ? Math.ceil((entry.reset - now) / 1000) : 0;
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(token: string, expires: Date, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${secure ? "; Secure" : ""}`;
}

export function clearedCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}
