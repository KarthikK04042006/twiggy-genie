import { eq } from "drizzle-orm";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AppDatabase } from "../db/client.js";
import { authTokens } from "../db/schema.js";
import { sendError } from "../http/errors.js";
import { hashOpaqueToken } from "./tokens.js";

export interface AuthContext {
  userId: string;
  tokenId: string;
  tokenKind: "rest" | "eval";
}

export function requireAuthContext(res: Response): AuthContext {
  const auth = res.locals.auth as AuthContext | undefined;
  if (!auth) {
    throw new Error("Authenticated route is missing auth middleware");
  }
  return auth;
}

export function createAuthMiddleware(
  db: AppDatabase,
  tokenPepper: string,
): RequestHandler {
  return async function authMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    const header = req.header("authorization");
    const match = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
    if (!match || !match[1] || match[1].length > 512) {
      sendError(res, 401, "UNAUTHORIZED", "Missing or invalid bearer token");
      return;
    }

    const tokenHash = hashOpaqueToken(match[1], tokenPepper);
    const [row] = await db
      .select({
        id: authTokens.id,
        userId: authTokens.userId,
        kind: authTokens.kind,
        expiresAt: authTokens.expiresAt,
        revokedAt: authTokens.revokedAt,
      })
      .from(authTokens)
      .where(eq(authTokens.tokenHash, tokenHash))
      .limit(1);

    const now = new Date();
    if (
      !row ||
      row.revokedAt !== null ||
      (row.expiresAt !== null && row.expiresAt <= now)
    ) {
      sendError(res, 401, "UNAUTHORIZED", "Missing or invalid bearer token");
      return;
    }

    res.locals.auth = {
      userId: row.userId,
      tokenId: row.id,
      tokenKind: row.kind,
    } satisfies AuthContext;
    next();
  };
}
