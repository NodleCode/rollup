import { keccak256, toBigInt, toUtf8Bytes } from "ethers";
import { NAME_SERVICE_INTERFACE } from "./interfaces";
import { nameServiceContracts } from "./setup";
import { HttpError } from "./types";

const NAME_ALREADY_EXISTS = "NameAlreadyExists";

export function nameAlreadyRegisteredError() {
  return new HttpError("Name already registered", 409);
}

export function isNameAlreadyExistsError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;

  const data = "data" in error ? (error as { data?: unknown }).data : undefined;
  if (typeof data === "string" && data.startsWith("0x")) {
    try {
      const parsed = NAME_SERVICE_INTERFACE.parseError(data);
      if (parsed?.name === NAME_ALREADY_EXISTS) return true;
    } catch {
      // Fall through to the message check when the payload is not this error.
    }
  }

  const message =
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "";
  return message.includes(NAME_ALREADY_EXISTS);
}

export async function assertNameAvailable(
  name: string,
  subdomain: keyof typeof nameServiceContracts,
) {
  const contract = nameServiceContracts[subdomain];
  if (!contract) {
    throw new HttpError("Invalid domain or tld", 400);
  }

  const tokenId = toBigInt(keccak256(toUtf8Bytes(name)));
  const expiresAt = BigInt(await contract.expires(tokenId));
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (expiresAt > now) {
    throw nameAlreadyRegisteredError();
  }
}
