import argon2 from "argon2";

/** argon2id with the library's defaults (memory-hard; parameters are stored in the hash). */
export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, { type: argon2.argon2id });
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    // A malformed stored hash is a failed login, not a crash.
    return false;
  }
}

let dummyHash: Promise<string> | undefined;
/** Hash to verify against when the email is unknown, so both paths take about the same time. */
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword("not-a-real-password-used-for-timing-only");
  return dummyHash;
}
