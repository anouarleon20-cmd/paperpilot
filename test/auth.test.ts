import assert from "node:assert/strict";
import { test } from "node:test";
import { Auth, AuthError, hashPassword, parseCookies, RateLimiter, verifyPassword } from "../server/auth.ts";
import { openDb } from "../server/db.ts";

test("hashes and verifies passwords with scrypt", async () => {
  const hash = await hashPassword("correct horse battery");
  assert.match(hash, /^scrypt\$32768\$/);
  assert.ok(await verifyPassword("correct horse battery", hash));
  assert.ok(!(await verifyPassword("wrong horse battery", hash)));
});

test("registers, logs in, and resolves sessions from tokens", async () => {
  const auth = new Auth(openDb(":memory:"));
  const user = await auth.register("Sam@Example.com", "a-long-password", "Sam");
  assert.equal(user.email, "sam@example.com");
  await assert.rejects(auth.register("sam@example.com", "another-password"), AuthError);
  await assert.rejects(auth.login("sam@example.com", "nope-nope-nope"), /Wrong email or password/);
  await assert.rejects(auth.login("ghost@example.com", "a-long-password"), /Wrong email or password/);
  assert.equal((await auth.login("SAM@example.com", "a-long-password")).id, user.id);

  const { token } = auth.createSession(user.id);
  assert.equal(auth.userForToken(token)?.id, user.id);
  assert.equal(auth.userForToken("forged"), null);
  auth.destroySession(token);
  assert.equal(auth.userForToken(token), null);
});

test("changing the password signs out every session", async () => {
  const auth = new Auth(openDb(":memory:"));
  const user = await auth.register("a@b.co", "first-password");
  const { token } = auth.createSession(user.id);
  await assert.rejects(auth.changePassword(user.id, "wrong", "second-password"));
  await auth.changePassword(user.id, "first-password", "second-password");
  assert.equal(auth.userForToken(token), null);
  assert.ok(await auth.login("a@b.co", "second-password"));
});

test("rate limiter and cookie parsing", () => {
  const rl = new RateLimiter(3, 60_000);
  assert.deepEqual([rl.check("k", 0), rl.check("k", 1), rl.check("k", 2)], [0, 0, 0]);
  assert.ok(rl.check("k", 3) > 0);
  assert.equal(rl.check("k", 60_001), 0, "window resets");
  assert.deepEqual(parseCookies("a=1; pp_session=abc%3D; b"), { a: "1", pp_session: "abc=" });
});
