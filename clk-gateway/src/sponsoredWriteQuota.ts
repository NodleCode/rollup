import admin from "firebase-admin";
import { HttpError } from "./types";

const QUOTA_COLLECTION = "sponsoredWriteQuotas";

// Registrations and text records share this. The apps make a handful a day.
export const DAILY_SPONSORED_WRITES_PER_OWNER = 20;

/**
 * Counts a write against the owner's quota for the current UTC day. Call it
 * after the owner is authenticated, so nobody can use up another owner's quota,
 * and before any other write in the transaction, because Firestore requires
 * reads to come first.
 */
export async function reserveSponsoredWrite(
  transaction: admin.firestore.Transaction,
  owner: string,
): Promise<void> {
  const ref = admin.firestore().collection(QUOTA_COLLECTION).doc(owner);
  const today = new Date(Date.now()).toISOString().slice(0, 10);
  const snapshot = await transaction.get(ref);
  // The stored day can be later than `today` if the read waited past midnight
  // or another instance's clock is ahead. Going back would reset the count.
  const storedDay: string = snapshot.get("day") ?? "";
  const day = storedDay > today ? storedDay : today;
  const used = storedDay === day ? snapshot.get("count") : 0;
  if (used >= DAILY_SPONSORED_WRITES_PER_OWNER) {
    throw new HttpError(
      "Daily limit of sponsored writes reached, try again tomorrow",
      429,
    );
  }
  transaction.set(ref, { day, count: used + 1 });
}
