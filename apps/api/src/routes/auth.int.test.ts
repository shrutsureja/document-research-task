import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { closePool } from "../db/pool";
import { createLogger } from "../logger";
import { testConfig, truncateAll, useTestPool } from "../../test/db";

const app = createApp(testConfig(), createLogger("silent"));
const creds = { email: "Ada@Example.com", password: "correct horse battery" };

function sessionCookie(res: request.Response): string {
  const raw = res.headers["set-cookie"] as unknown;
  const list = Array.isArray(raw) ? (raw as string[]) : [];
  const sid = list.find((c) => c.startsWith("sid="));
  if (!sid) throw new Error("no session cookie");
  return sid.split(";")[0] ?? "";
}

beforeAll(() => {
  useTestPool();
});
afterAll(async () => {
  await closePool();
});
beforeEach(async () => {
  await truncateAll();
});

describe("auth", () => {
  it("signs up, sets an httpOnly lax session cookie, and /me returns the user", async () => {
    const res = await request(app).post("/api/auth/signup").send(creds).expect(201);
    expect(res.body.user.email).toBe("ada@example.com");
    const header = (res.headers["set-cookie"] as unknown as string[]).join(";");
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=Lax/);
    const me = await request(app).get("/api/auth/me").set("Cookie", sessionCookie(res)).expect(200);
    expect(me.body.user.email).toBe("ada@example.com");
  });

  it("stores an argon2id hash, never the password", async () => {
    await request(app).post("/api/auth/signup").send(creds).expect(201);
    const { rows } = await useTestPool().query<{ password_hash: string }>("SELECT password_hash FROM users");
    expect(rows[0]?.password_hash.startsWith("$argon2id$")).toBe(true);
    expect(rows[0]?.password_hash).not.toContain(creds.password);
  });

  it("stores only a hash of the session token", async () => {
    const res = await request(app).post("/api/auth/signup").send(creds).expect(201);
    const token = decodeURIComponent(sessionCookie(res).slice("sid=".length));
    const { rows } = await useTestPool().query<{ token_hash: Buffer }>("SELECT token_hash FROM sessions");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash.toString("utf8")).not.toContain(token);
  });

  it("rejects a duplicate email with 409", async () => {
    await request(app).post("/api/auth/signup").send(creds).expect(201);
    const res = await request(app)
      .post("/api/auth/signup")
      .send({ ...creds, email: "ada@example.com" })
      .expect(409);
    expect(res.body.error.code).toBe("email_taken");
  });

  it("validates sign-up input with a stable error shape", async () => {
    const res = await request(app).post("/api/auth/signup").send({ email: "nope", password: "short" }).expect(400);
    expect(res.body).toEqual({ error: { code: "invalid_input", message: expect.any(String) } });
  });

  it("logs in with the right password and not with a wrong one or an unknown email", async () => {
    await request(app).post("/api/auth/signup").send(creds).expect(201);
    const ok = await request(app).post("/api/auth/login").send(creds).expect(200);
    expect(sessionCookie(ok)).toMatch(/^sid=/);
    const bad = await request(app)
      .post("/api/auth/login")
      .send({ ...creds, password: "wrong password!" })
      .expect(401);
    expect(bad.body.error.code).toBe("invalid_credentials");
    const unknown = await request(app)
      .post("/api/auth/login")
      .send({ email: "nobody@example.com", password: "whatever123" })
      .expect(401);
    expect(unknown.body.error.message).toBe(bad.body.error.message);
  });

  it("logout ends the session server-side", async () => {
    const res = await request(app).post("/api/auth/signup").send(creds).expect(201);
    const cookie = sessionCookie(res);
    await request(app).post("/api/auth/logout").set("Cookie", cookie).expect(204);
    await request(app).get("/api/auth/me").set("Cookie", cookie).expect(401);
  });

  it("rejects a missing, forged or unsigned cookie", async () => {
    await request(app).get("/api/auth/me").expect(401);
    await request(app).get("/api/auth/me").set("Cookie", "sid=made-up").expect(401);
    await request(app).get("/api/auth/me").set("Cookie", "sid=s%3Aforged.badsignature").expect(401);
  });

  it("unknown API paths return the JSON error shape", async () => {
    const res = await request(app).get("/api/nope").expect(404);
    expect(res.body).toEqual({ error: { code: "not_found", message: "Not found" } });
  });
});
