import type { NextFunction, Request, RequestHandler, Response } from "express";
import { HttpError } from "../http/errors";
import { resolveSession, SESSION_COOKIE } from "./sessions";

export interface AuthedUser {
  id: string;
  email: string;
}

/** Reads the signed session cookie. Returns undefined when absent or tampered with. */
export function sessionToken(req: Request): string | undefined {
  const signed: unknown = req.signedCookies[SESSION_COOKIE];
  return typeof signed === "string" && signed !== "" ? signed : undefined;
}

/** Puts the signed-in user on res.locals.user, or answers 401. */
export const requireUser: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  const token = sessionToken(req);
  if (!token) {
    next(new HttpError(401, "unauthenticated", "Please sign in."));
    return;
  }
  resolveSession(token)
    .then((session) => {
      if (!session) {
        next(new HttpError(401, "unauthenticated", "Please sign in."));
        return;
      }
      const user: AuthedUser = { id: session.userId, email: session.email };
      res.locals.user = user;
      next();
    })
    .catch(next);
};

export function currentUser(res: Response): AuthedUser {
  const user: unknown = res.locals.user;
  if (typeof user !== "object" || user === null || !("id" in user) || !("email" in user)) {
    throw new Error("requireUser middleware missing on this route");
  }
  return user as AuthedUser;
}
