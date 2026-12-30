import { keccak256, toUtf8Bytes } from "ethers";
import admin from "firebase-admin";
import { buildTypedData, validateSignature } from "./helpers";
import { reserveSponsoredWrite } from "./sponsoredWriteQuota";
import { HttpError } from "./types";

type TextRecord = { name: string; key: string; value: string };

const NONCE_COLLECTION = "textRecordNonces";

// Expiries are aligned to this window so the gateway can rebuild the signed
// payload without the client echoing the expiry back. A message is valid for
// between one and two windows.
const EXPIRY_WINDOW_SECONDS = 300;

const TEXT_RECORD_TYPES = {
  TextRecord: [
    { name: "name", type: "string" },
    { name: "key", type: "string" },
    { name: "value", type: "string" },
    { name: "nonce", type: "string" },
    { name: "expiresAt", type: "string" },
  ],
};

function nonceRef({ name, key }: TextRecord) {
  // Hashed because a key may contain "/", which Firestore reads as a path.
  const id = keccak256(toUtf8Bytes(JSON.stringify([name, key])));
  return admin.firestore().collection(NONCE_COLLECTION).doc(id);
}

function latestExpiry() {
  const window = Math.floor(Date.now() / 1000 / EXPIRY_WINDOW_SECONDS);
  return (window + 2) * EXPIRY_WINDOW_SECONDS;
}

function buildTextRecordTypedData(
  { name, key, value }: TextRecord,
  nonce: number,
  expiresAt: number,
) {
  return buildTypedData(
    { name, key, value, nonce: String(nonce), expiresAt: String(expiresAt) },
    TEXT_RECORD_TYPES,
  );
}

async function readNonce(record: TextRecord): Promise<number> {
  const snapshot = await nonceRef(record).get();
  return snapshot.get("nonce") ?? 0;
}

export async function createTextRecordMessage(record: TextRecord) {
  return buildTextRecordTypedData(
    record,
    await readNonce(record),
    latestExpiry(),
  );
}

/** Returns the nonce the signature commits to, to be passed to `consumeTextRecordNonce`. */
export async function verifyTextRecordSignature(
  record: TextRecord,
  signature: string,
  expectedSigner: string,
): Promise<number> {
  const nonce = await readNonce(record);
  const latest = latestExpiry();
  const isValid = [latest, latest - EXPIRY_WINDOW_SECONDS].some((expiresAt) =>
    validateSignature({
      typedData: buildTextRecordTypedData(record, nonce, expiresAt),
      signature,
      expectedSigner,
    }),
  );
  if (!isValid) {
    throw new HttpError("Invalid, expired or already used signature", 403);
  }
  return nonce;
}

/**
 * Must complete before the write is sponsored. The transaction lets only one
 * of several concurrent requests, on any gateway instance, use a signature.
 * A write over the owner's quota leaves the signature unused.
 */
export async function consumeTextRecordNonce(
  record: TextRecord,
  nonce: number,
  owner: string,
): Promise<void> {
  const ref = nonceRef(record);
  await admin.firestore().runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if ((snapshot.get("nonce") ?? 0) !== nonce) {
      throw new HttpError("Signature already used", 409);
    }
    await reserveSponsoredWrite(transaction, owner);
    transaction.set(ref, { nonce: nonce + 1 });
  });
}
