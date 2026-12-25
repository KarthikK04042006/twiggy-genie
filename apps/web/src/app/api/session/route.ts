import {
  evalTokenSchema,
  loginSchema,
  signupSchema,
} from "@twiggy/shared";
import { z } from "zod";
import { ConfigError, getServerUrl } from "../../../lib/env";
import { jsonError } from "../../../lib/http";

export const runtime = "nodejs";

const sessionEnvelopeSchema = z.object({
  action: z.enum(["login", "signup", "eval"]),
  payload: z.unknown(),
});

function validationError(issues: unknown): Response {
  return jsonError(400, "VALIDATION_ERROR", "Invalid session request", issues);
}

async function forwardToServer(
  serverUrl: string,
  path: string,
  payload: unknown,
): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetch(`${serverUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return jsonError(
      502,
      "SERVER_UNAVAILABLE",
      "Commerce server is unavailable",
    );
  }

  const text = await upstream.text();
  if (!upstream.ok) {
    return new Response(
      text.length > 0
        ? text
        : JSON.stringify({
            error: {
              code: "UPSTREAM_ERROR",
              message: "Commerce server request failed",
            },
          }),
      {
        status: upstream.status,
        headers: { "content-type": "application/json" },
      },
    );
  }

  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    return jsonError(
      502,
      "INVALID_UPSTREAM_RESPONSE",
      "Commerce server returned an invalid response",
    );
  }
  return Response.json(data, { status: upstream.status });
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, "INVALID_JSON", "Request body must be valid JSON");
  }

  const envelope = sessionEnvelopeSchema.safeParse(body);
  if (!envelope.success) {
    return validationError(envelope.error.issues);
  }

  let serverUrl: string;
  try {
    serverUrl = getServerUrl();
  } catch (error) {
    return jsonError(
      500,
      "CONFIG_ERROR",
      error instanceof ConfigError
        ? error.message
        : "Server configuration is invalid",
    );
  }

  const { action, payload } = envelope.data;

  if (action === "login") {
    const parsed = loginSchema.safeParse(payload);
    if (!parsed.success) {
      return validationError(parsed.error.issues);
    }
    return forwardToServer(serverUrl, "/api/auth/login", parsed.data);
  }

  if (action === "signup") {
    const parsed = signupSchema.safeParse(payload);
    if (!parsed.success) {
      return validationError(parsed.error.issues);
    }
    return forwardToServer(serverUrl, "/api/auth/signup", parsed.data);
  }

  const parsed = evalTokenSchema.safeParse(payload);
  if (!parsed.success) {
    return validationError(parsed.error.issues);
  }

  const tokenResponse = await forwardToServer(
    serverUrl,
    "/api/eval/token",
    parsed.data,
  );
  if (!tokenResponse.ok) {
    return tokenResponse;
  }

  const tokenBody = (await tokenResponse.json()) as unknown;
  if (
    typeof tokenBody !== "object" ||
    tokenBody === null ||
    typeof (tokenBody as Record<string, unknown>).token !== "string"
  ) {
    return jsonError(
      502,
      "INVALID_UPSTREAM_RESPONSE",
      "Eval token response was invalid",
    );
  }
  const token = (tokenBody as { token: string }).token;

  let meResponse: Response;
  try {
    meResponse = await fetch(`${serverUrl}/api/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return jsonError(
      502,
      "SERVER_UNAVAILABLE",
      "Commerce server is unavailable",
    );
  }
  if (!meResponse.ok) {
    return jsonError(
      502,
      "INVALID_UPSTREAM_RESPONSE",
      "Could not load the new eval user profile",
    );
  }
  const me = (await meResponse.json()) as unknown;
  if (typeof me !== "object" || me === null || Array.isArray(me)) {
    return jsonError(
      502,
      "INVALID_UPSTREAM_RESPONSE",
      "Eval profile response was invalid",
    );
  }
  return Response.json(
    { token, ...(me as Record<string, unknown>) },
    { status: 201 },
  );
}
