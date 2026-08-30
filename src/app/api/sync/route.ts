import { NextResponse, type NextRequest } from "next/server";
import { sessionUser } from "@/lib/server/auth-config";
import { DatabaseNotConfigured, deleteState, readState, writeState } from "@/lib/server/db";

/**
 * Encrypted sync for the signed-in account.
 *
 * The body is an opaque AES-GCM blob produced on the device. This route never
 * inspects it and could not read it if it tried — that is the point. It is
 * checked only for shape and size, because storage is not unbounded.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A sealed snapshot is a few hundred KB at most; well past that is abuse. */
const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function unavailable(error: unknown) {
  if (!(error instanceof DatabaseNotConfigured)) return null;
  return json({ error: error.message }, 503);
}

/**
 * Mutating requests must be same-origin. The session cookie is SameSite=Lax,
 * which already keeps cross-site POSTs from carrying it; this is the second
 * layer, and it also refuses a request that arrives with a foreign Origin.
 */
function crossOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  return new URL(origin).host !== request.headers.get("host");
}

/**
 * The shape the client promises — this is `EncryptedBlob` from lib/crypto:
 * version, salt, IV and ciphertext, all base64. Kept in sync with that type
 * deliberately rather than loosened, because this check is what stops a client
 * bug from putting plaintext in the column.
 */
function isSealedPayload(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const blob = value as Record<string, unknown>;
  return (
    blob.v === 1 &&
    typeof blob.ct === "string" &&
    typeof blob.iv === "string" &&
    typeof blob.salt === "string"
  );
}

export async function GET() {
  try {
    const user = await sessionUser();
    if (!user) return json({ error: "Not signed in" }, 401);
    const state = await readState(user.id);
    return json({ state });
  } catch (error) {
    return unavailable(error) ?? json({ error: "Sync is unavailable" }, 500);
  }
}

export async function PUT(request: NextRequest) {
  try {
    if (crossOrigin(request)) return json({ error: "Cross-origin request refused" }, 403);
    const user = await sessionUser();
    if (!user) return json({ error: "Not signed in" }, 401);

    const raw = await request.text();
    if (raw.length > MAX_PAYLOAD_BYTES) return json({ error: "Snapshot too large" }, 413);

    let body: { payload?: unknown; version?: unknown };
    try {
      body = JSON.parse(raw) as typeof body;
    } catch {
      return json({ error: "A JSON object body is required" }, 400);
    }

    // Refusing an unsealed payload is a real guard, not a formality: it is what
    // stops a client bug from uploading plaintext reflections to a server that
    // is documented never to hold any.
    if (!isSealedPayload(body.payload)) {
      return json({ error: "Payload must be an encrypted blob" }, 400);
    }

    const version = Number.isInteger(body.version) ? (body.version as number) : 1;
    const { updated_at } = await writeState(user.id, body.payload, version);
    return json({ updated_at });
  } catch (error) {
    return unavailable(error) ?? json({ error: "Sync is unavailable" }, 500);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    if (crossOrigin(request)) return json({ error: "Cross-origin request refused" }, 403);
    const user = await sessionUser();
    if (!user) return json({ error: "Not signed in" }, 401);
    await deleteState(user.id);
    return json({ ok: true });
  } catch (error) {
    return unavailable(error) ?? json({ error: "Sync is unavailable" }, 500);
  }
}
