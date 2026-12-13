import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import type { ApiError } from "@app/shared";
import type { Logger } from "../logger";

/** An error with a stable code and a message that is safe to show the user. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const notFound = (what = "Not found"): HttpError => new HttpError(404, "not_found", what);

export function errorBody(code: string, message: string): ApiError {
  return { error: { code, message } };
}

export const apiNotFound: RequestHandler = (_req, res) => {
  res.status(404).json(errorBody("not_found", "Not found"));
};

/** The one error middleware: a stable { error: { code, message } } shape, no stack traces. */
export function errorHandler(log: Logger): ErrorRequestHandler {
  return (err: unknown, req, res, _next) => {
    if (err instanceof HttpError) {
      res.status(err.status).json(errorBody(err.code, err.message));
      return;
    }
    if (err instanceof ZodError) {
      const first = err.issues[0];
      res.status(400).json(errorBody("invalid_input", first ? first.message : "Invalid input"));
      return;
    }
    // Express body parser errors (bad JSON, too large) carry a status and a type.
    if (typeof err === "object" && err !== null && "status" in err && typeof err.status === "number" && err.status < 500) {
      res.status(err.status).json(errorBody("bad_request", "The request could not be read."));
      return;
    }
    log.error({ err, method: req.method, path: req.path }, "unhandled error");
    res.status(500).json(errorBody("internal", "Something went wrong."));
  };
}
