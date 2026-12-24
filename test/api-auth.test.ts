import assert from "node:assert/strict";
import { after, test } from "node:test";
import { client, startApp } from "./helpers.ts";

const app = await startApp();
after(() => app.close());

test("register, session cookie, me, logout", async () => {
  const c = client(app.base);
  const reg = await c("POST", "/api/auth/register", { email: "sam@example.nl", password: "long-enough-password", name: "Sam" });
  assert.equal(reg.status, 200);
  assert.match(reg.headers.get("set-cookie")!, /pp_session=.+; Path=\/; HttpOnly; SameSite=Lax/);
  assert.equal((await c("GET", "/api/me")).data.user.name, "Sam");
  await c("POST", "/api/auth/logout");
  assert.equal((await c("GET", "/api/me")).data.user, null);
  assert.equal((await c("POST", "/api/auth/login", { email: "sam@example.nl", password: "wrong-password!" })).status, 400);
  assert.equal((await c("POST", "/api/auth/login", { email: "SAM@example.nl", password: "long-enough-password" })).status, 200);
});

test("CSRF: writes need same origin and the custom header", async () => {
  const c = client(app.base);
  assert.equal((await c("POST", "/api/auth/login", { email: "x@y.z", password: "whatever-1234" }, { origin: "https://evil.example" })).status, 403);
  const res = await fetch(`${app.base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(res.status, 403);
  assert.match(res.headers.get("content-security-policy")!, /default-src 'self'/);
});

test("sign-in attempts are rate limited", async () => {
  const c = client(app.base);
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await c("POST", "/api/auth/login", { email: "victim@example.nl", password: `guess-number-${i}` })).status;
  assert.equal(last, 429);
});
