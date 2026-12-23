export function safeErrorMessage(error: unknown): string {
  let message = error instanceof Error ? error.message : "Unknown error";
  const rawUrl = (process.env.DATABASE_URL ?? "").trim();
  if (rawUrl.length > 0) {
    message = message.split(rawUrl).join("[redacted]");
    try {
      const url = new URL(rawUrl);
      if (url.password.length > 0) {
        message = message.split(url.password).join("[redacted]");
        const decoded = decodeURIComponent(url.password);
        if (decoded !== url.password) {
          message = message.split(decoded).join("[redacted]");
        }
      }
    } catch {
      return message;
    }
  }
  return message;
}
