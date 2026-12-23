import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { RateLimitConfig } from "../config/env.js";
import { sendError } from "./errors.js";

interface WindowEntry {
  count: number;
  resetAt: number;
}

export function createRateLimiter(
  options: RateLimitConfig & { now?: () => number },
): RequestHandler {
  const now = options.now ?? Date.now;
  const hits = new Map<string, WindowEntry>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const current = now();

    if (hits.size > 1000) {
      for (const [entryKey, entry] of hits) {
        if (entry.resetAt <= current) {
          hits.delete(entryKey);
        }
      }
    }

    let entry = hits.get(key);
    if (!entry || entry.resetAt <= current) {
      entry = { count: 0, resetAt: current + options.windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, options.limit - entry.count);

    res.setHeader("RateLimit-Limit", String(options.limit));
    res.setHeader("RateLimit-Remaining", String(remaining));
    res.setHeader("RateLimit-Reset", String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > options.limit) {
      const retryAfter = Math.max(
        1,
        Math.ceil((entry.resetAt - current) / 1000),
      );
      res.setHeader("Retry-After", String(retryAfter));
      sendError(
        res,
        429,
        "RATE_LIMITED",
        "Too many eval token requests; try again later",
      );
      return;
    }

    next();
  };
}
