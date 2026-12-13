import { Router, type CookieOptions, type Response } from "express";
import { credentialsSchema, type MeResponse } from "@app/shared";
import type { Config } from "../config";
import { currentUser, requireUser, sessionToken } from "../auth/middleware";
import { getDummyHash, hashPassword, verifyPassword } from "../auth/password";
import { endSession, resolveSession, SESSION_COOKIE, startSession } from "../auth/sessions";
import { createUser, EmailTakenError, findUserByEmail } from "../data/users";
import { HttpError } from "../http/errors";

export function authRouter(config: Config): Router {
  const router = Router();

  const cookieOptions = (): CookieOptions => ({
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    signed: true,
    path: "/",
  });

  const signIn = async (res: Response, user: { id: string; email: string }, status: number): Promise<void> => {
    const { token, expiresAt } = await startSession(user.id, config.sessionTtlDays);
    res.cookie(SESSION_COOKIE, token, { ...cookieOptions(), expires: expiresAt });
    const body: MeResponse = { user: { id: user.id, email: user.email } };
    res.status(status).json(body);
  };

  router.post("/signup", async (req, res) => {
    const { email, password } = credentialsSchema.parse(req.body);
    const passwordHash = await hashPassword(password);
    try {
      const user = await createUser(email, passwordHash);
      await signIn(res, user, 201);
    } catch (err: unknown) {
      if (err instanceof EmailTakenError) {
        throw new HttpError(409, "email_taken", "An account with this email already exists. Try signing in.");
      }
      throw err;
    }
  });

  router.post("/login", async (req, res) => {
    const parsed = credentialsSchema.safeParse(req.body);
    // Any malformed credentials are just a failed login: don't reveal which rule failed.
    if (!parsed.success) throw new HttpError(401, "invalid_credentials", "Email or password is incorrect.");
    const { email, password } = parsed.data;
    const user = await findUserByEmail(email);
    const ok = await verifyPassword(user?.passwordHash ?? (await getDummyHash()), password);
    if (!user || !ok) throw new HttpError(401, "invalid_credentials", "Email or password is incorrect.");
    await signIn(res, user, 200);
  });

  router.post("/logout", async (req, res) => {
    const token = sessionToken(req);
    if (token) {
      const session = await resolveSession(token);
      if (session) await endSession(session.userId, token);
    }
    const { signed, ...clearOptions } = cookieOptions();
    res.clearCookie(SESSION_COOKIE, clearOptions);
    res.status(204).end();
  });

  router.get("/me", requireUser, (_req, res) => {
    const user = currentUser(res);
    const body: MeResponse = { user: { id: user.id, email: user.email } };
    res.json(body);
  });

  return router;
}
