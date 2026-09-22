export class RequestBodyTooLargeError extends Error {
  constructor(public readonly limitBytes: number) {
    super(`Request body exceeded ${limitBytes} bytes`);
    this.name = "RequestBodyTooLargeError";
  }
}

/** Read a Fetch Request body while enforcing a real byte ceiling.
 * Content-Length is only a hint; chunked/missing headers still pass through
 * this counter before JSON parsing can allocate an unbounded string. */
export async function readRequestTextLimited(request: Request, limitBytes: number): Promise<string> {
  if (!Number.isFinite(limitBytes) || limitBytes <= 0) throw new Error("limitBytes must be positive");
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limitBytes) {
        await reader.cancel();
        throw new RequestBodyTooLargeError(limitBytes);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
