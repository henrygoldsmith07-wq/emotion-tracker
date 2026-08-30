import "server-only";

/**
 * Postgres access for accounts and encrypted sync.
 *
 * The database is optional. With no DATABASE_URL the app runs exactly as it
 * always has — local-first on IndexedDB, no accounts, nothing server-side.
 * Every helper here throws `DatabaseNotConfigured`, and the routes translate
 * that into a clear 503 rather than a stack trace.
 */
import { neon } from "@neondatabase/serverless";

export class DatabaseNotConfigured extends Error {
  constructor() {
    super(
      "Accounts are not configured for this deployment. Set DATABASE_URL to a " +
        "pooled Postgres connection string to enable sign-in and sync.",
    );
    this.name = "DatabaseNotConfigured";
  }
}

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

let client: ReturnType<typeof neon> | null = null;

function sql() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new DatabaseNotConfigured();
  // Connect lazily: doing it at module scope would fire during builds and
  // prerenders, which import every route module.
  client ??= neon(url);
  return client;
}

export async function queryRows<T>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await sql().query(text, params)) as T[];
}

export interface UserRow {
  id: string;
  email: string;
  google_sub: string | null;
  name: string | null;
  image: string | null;
  created_at: string;
}

export async function findUserById(id: string): Promise<UserRow | null> {
  const rows = await queryRows<UserRow>("select * from users where id = $1", [id]);
  return rows[0] ?? null;
}

/**
 * Resolves the app user behind a verified Google profile, creating or linking
 * one as needed.
 *
 * Matching is by `google_sub` first — it survives the user changing the address
 * on their Google account — then by email. Email is only trusted as a link key
 * because the caller has already checked Google marked it verified.
 *
 * One statement, so two concurrent first sign-ins cannot both insert.
 */
export async function upsertGoogleUser(profile: {
  sub: string;
  email: string;
  name?: string | null;
  image?: string | null;
}): Promise<UserRow> {
  const email = profile.email.trim().toLowerCase();
  const rows = await queryRows<UserRow>(
    `WITH linked AS (
       UPDATE users SET name = COALESCE($3, name), image = COALESCE($4, image)
        WHERE google_sub = $2
        RETURNING *
     ), inserted AS (
       INSERT INTO users (email, google_sub, name, image)
       SELECT $1, $2, $3, $4
        WHERE NOT EXISTS (SELECT 1 FROM linked)
       ON CONFLICT (email) DO UPDATE
          SET google_sub = EXCLUDED.google_sub,
              name = COALESCE(users.name, EXCLUDED.name),
              image = COALESCE(users.image, EXCLUDED.image)
       RETURNING *
     )
     SELECT * FROM linked
     UNION ALL
     SELECT * FROM inserted`,
    [email, profile.sub, profile.name ?? null, profile.image ?? null],
  );
  const user = rows[0];
  if (!user) throw new Error("Could not resolve a Google account");
  return user;
}

/** The sealed snapshot this account last pushed, or null. */
export async function readState(
  userId: string,
): Promise<{ payload: unknown; updated_at: string; version: number } | null> {
  const rows = await queryRows<{ payload: unknown; updated_at: string; version: number }>(
    "select payload, updated_at, version from user_state where user_id = $1",
    [userId],
  );
  return rows[0] ?? null;
}

/**
 * Replaces this account's sealed snapshot. The server never inspects the
 * payload — it cannot, it is ciphertext — so this is a whole-blob overwrite
 * and the client decides whether its copy is newer.
 */
export async function writeState(
  userId: string,
  payload: unknown,
  version: number,
): Promise<{ updated_at: string }> {
  const rows = await queryRows<{ updated_at: string }>(
    `insert into user_state (user_id, payload, version, updated_at)
     values ($1, $2, $3, now())
     on conflict (user_id) do update
       set payload = excluded.payload, version = excluded.version, updated_at = now()
     returning updated_at`,
    [userId, JSON.stringify(payload), version],
  );
  return rows[0];
}

export async function deleteState(userId: string): Promise<void> {
  await queryRows("delete from user_state where user_id = $1", [userId]);
}
