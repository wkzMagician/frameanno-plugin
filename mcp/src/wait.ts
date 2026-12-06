/** One agent call, bounded HTTP polls. Waiting never changes a session. */
export async function waitForReview<T extends { review_status: string }>(
  poll: (seconds: number, signal: AbortSignal) => Promise<T>,
  timeoutSec = 600,
  signal?: AbortSignal,
  now = Date.now,
): Promise<T> {
  const deadline = now() + timeoutSec * 1000;
  const total = AbortSignal.timeout(timeoutSec * 1000);
  const combined = signal ? AbortSignal.any([signal, total]) : total;
  let latest: T | undefined;
  try {
    do {
      combined.throwIfAborted();
      latest = await poll(Math.min(60, Math.max(0, (deadline - now()) / 1000)), combined);
      if (latest.review_status === "submitted") return latest;
    } while (now() < deadline);
  } catch (error) {
    if (signal?.aborted || !total.aborted || !latest) throw error;
  }
  return latest!;
}

export function requireCallbackSecret(url?: string, secret?: string) {
  if (url && !secret) throw new Error("提供 callback_url 时必须同时提供 callback_secret（8–128 位）");
}
