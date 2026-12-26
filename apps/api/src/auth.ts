import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Role } from "@suncma/shared";
import { type Db, one, rows } from "./db.ts";
import { AppError, forbidden } from "./errors.ts";

const derive = promisify(scrypt) as (secret: string, salt: Buffer, length: number) => Promise<Buffer>;
const SESSION_HOURS = 12;
const PIN_ATTEMPTS = 5;
const PIN_LOCK_MINUTES = 5;

export interface Staff { id: number; storeId: number; firstName: string; lastName: string; role: Role }

export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64")}:${(await derive(secret, salt, 32)).toString("base64")}`;
}

export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  const [salt = "", hash = ""] = stored.split(":");
  const expected = Buffer.from(hash, "base64");
  const actual = await derive(secret, Buffer.from(salt, "base64"), 32);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const STAFF = `s.id, s.store_id AS "storeId", s.first_name AS "firstName", s.last_name AS "lastName", s.role`;
const decoy = hashSecret("no such account"); // keeps timing the same for unknown usernames

export async function login(db: Db, username: string, password: string): Promise<string> {
  const user = await one<{ id: number; password_hash: string }>(
    db, "SELECT id, password_hash FROM staff WHERE username = lower($1) AND active", [username]);
  const ok = await verifySecret(password, user?.password_hash ?? (await decoy));
  if (!user || !ok) throw new AppError(401, "bad_login", "That username and password don't match");
  const token = randomBytes(32).toString("base64url");
  await rows(db, "DELETE FROM sessions WHERE expires_at < now()");
  await rows(db, `INSERT INTO sessions VALUES ($1, $2, now() + interval '${SESSION_HOURS} hours')`, [hashToken(token), user.id]);
  return token;
}

export async function logout(db: Db, token: string): Promise<void> {
  await rows(db, "DELETE FROM sessions WHERE token_hash = $1", [hashToken(token)]);
}

export async function authenticate(db: Db, header: string | undefined): Promise<Staff> {
  const token = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const staff = token && await one<Staff>(db,
    `SELECT ${STAFF} FROM sessions x JOIN staff s ON s.id = x.staff_id
     WHERE x.token_hash = $1 AND x.expires_at > now() AND s.active`, [hashToken(token)]);
  if (!staff) throw new AppError(401, "signed_out", "Sign in to continue");
  return staff;
}

/**
 * Checks the signed-in person's own PIN. Runs outside the posting transaction, so a wrong
 * attempt is still counted when nothing gets posted.
 */
export async function checkPin(db: Db, staffId: number, pin: string): Promise<void> {
  // Count the attempt (and lock on the last one) before checking, so parallel guesses can't slip past the limit.
  const s = await one<{ pin_hash: string; pin_failures: number }>(db,
    `UPDATE staff SET
       pin_failures = CASE WHEN pin_locked_until IS NULL THEN pin_failures + 1 ELSE 1 END,
       pin_locked_until = CASE WHEN pin_locked_until IS NULL AND pin_failures + 1 >= ${PIN_ATTEMPTS}
                               THEN now() + interval '${PIN_LOCK_MINUTES} minutes' END
     WHERE id = $1 AND (pin_locked_until IS NULL OR pin_locked_until <= now())
     RETURNING pin_hash, pin_failures`, [staffId]);
  const locked = () => forbidden(`Too many wrong PINs. Try again in ${PIN_LOCK_MINUTES} minutes.`, "pin_locked");
  if (!s) throw locked();
  if (await verifySecret(pin, s.pin_hash)) {
    await rows(db, "UPDATE staff SET pin_failures = 0, pin_locked_until = NULL WHERE id = $1", [staffId]);
    return;
  }
  if (s.pin_failures >= PIN_ATTEMPTS) throw locked();
  throw forbidden("That PIN is not right", "bad_pin");
}

export function requireManager(staff: Staff): void {
  if (staff.role !== "manager") throw forbidden("A manager needs to do this");
}
