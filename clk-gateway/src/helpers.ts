import admin from "firebase-admin";
import { NextFunction, Request, Response } from "express";
import {
  toUtf8Bytes,
  ErrorDescription,
  keccak256,
  verifyTypedData,
} from "ethers";
import {
  ZyfiSponsoredRequest,
  ZyfiSponsoredResponse,
  HttpError,
} from "./types";
import { zyfiSponsoredUrl } from "./setup";
import { DecodedIdToken } from "firebase-admin/lib/auth/token-verifier";

export function toLengthPrefixedBytes(
  sub: string,
  domain: string,
  top: string,
): Uint8Array {
  const totalLength = sub.length + domain.length + top.length + 3;
  const buffer = new Uint8Array(totalLength);

  let offset = 0;
  for (const part of [sub, domain, top]) {
    buffer.set([part.length], offset);
    buffer.set(toUtf8Bytes(part), offset + 1);
    offset += part.length + 1;
  }

  return buffer;
}

export function isParsableError(
  error: any,
): error is { data: string | Uint8Array } {
  return (
    error &&
    typeof error === "object" &&
    "data" in error &&
    error.data &&
    (typeof error.data === "string" || error.data instanceof Uint8Array)
  );
}

export type OffchainLookupArgs = {
  sender: string;
  urls: string[];
  callData: string;
  callbackFunction: string;
  extraData: string;
};

export function isOffchainLookupError(
  errorDisc: null | ErrorDescription,
): errorDisc is ErrorDescription & { args: OffchainLookupArgs } {
  return (
    errorDisc !== null &&
    typeof errorDisc.name === "string" &&
    errorDisc.name === "OffchainLookup" &&
    Array.isArray(errorDisc.args) &&
    typeof errorDisc.args[0] === "string" &&
    Array.isArray(errorDisc.args[1]) &&
    errorDisc.args[1].every((url: unknown) => typeof url === "string") &&
    typeof errorDisc.args[2] === "string" &&
    typeof errorDisc.args[3] === "string" &&
    typeof errorDisc.args[4] === "string"
  );
}

export async function fetchZyfiSponsored(
  request: ZyfiSponsoredRequest,
  operation = "unknown",
): Promise<ZyfiSponsoredResponse> {
  console.log(`ZyFi request [${operation}]: ${JSON.stringify(request)}`);

  // NB: `Response` in this module resolves to Express's type, so infer from fetch.
  let response: Awaited<ReturnType<typeof fetch>>;
  try {
    response = await fetch(zyfiSponsoredUrl!, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-API-KEY": process.env.ZYFI_API_KEY!,
      },
      body: JSON.stringify(request),
    });
  } catch (error) {
    // Network-level failure (DNS, TLS, connection reset). The request never
    // reached ZyFi, so there is no status or body to report.
    const cause = error instanceof Error ? error.message : String(error);
    console.error(`ZyFi network failure [${operation}]: ${cause}`);
    throw new Error(`Failed to reach zyfi sponsored [${operation}]: ${cause}`);
  }

  // Read as text before parsing: an error emitted by a proxy or load balancer
  // in front of ZyFi may be HTML or empty, and parsing that as JSON throws a
  // SyntaxError that discards the status needed to diagnose the failure.
  const rawBody = await response.text();
  let responseBody: unknown;
  try {
    responseBody = JSON.parse(rawBody);
  } catch {
    if (!response.ok) {
      console.error(
        `ZyFi error [${operation}] ${response.status} ${response.statusText} (non-JSON body): ${rawBody}`,
      );
      throw new Error(
        `Failed to fetch zyfi sponsored [${operation}]: ${response.status} ${response.statusText} — ${rawBody}`,
      );
    }
    console.error(
      `ZyFi returned a non-JSON success body [${operation}]: ${rawBody}`,
    );
    throw new Error(
      `Failed to parse zyfi sponsored response [${operation}]: ${rawBody}`,
    );
  }

  if (!response.ok) {
    console.error(
      `ZyFi error [${operation}] ${response.status} ${response.statusText}:`,
      responseBody,
    );
    const detail =
      (responseBody as { message?: string }).message ??
      JSON.stringify(responseBody);
    throw new Error(`Failed to fetch zyfi sponsored [${operation}]: ${detail}`);
  }

  console.log(`ZyFi response [${operation}]: ${JSON.stringify(responseBody)}`);
  return responseBody as ZyfiSponsoredResponse;
}

/**
 * Validate an Ethereum signature
 * @param {Object} params - Signature validation parameters
 * @param {string} params.typedData - Typed data
 * @param {string} params.signature - Signature to validate
 * @param {string} params.expectedSigner - Expected signer's address
 * @returns {boolean} - Whether the signature is valid
 */
export function validateSignature({
  typedData,
  signature,
  expectedSigner,
}: {
  typedData: ReturnType<typeof buildTypedData>;
  signature: string;
  expectedSigner: string;
}) {
  try {
    if (typedData.types.EIP712Domain) {
      // @ts-ignore
      delete typedData.types.EIP712Domain;
    }

    const signerAddress = verifyTypedData(
      typedData.domain,
      typedData.types,
      typedData.message,
      signature,
    );

    return signerAddress.toLowerCase() === expectedSigner.toLowerCase();
  } catch (error) {
    console.error("Signature validation error:", error);
    return false;
  }
}

/**
 * Get the hash of a message
 * @param {Object} data - Message data
 * @param {string} data.name - Name of the message
 * @param {string} data.owner - Owner of the message
 * @returns {string} - Hash of the message
 */
export function getMessageHash(data: { name: string }) {
  const message = data;
  const messageHash = keccak256(toUtf8Bytes(JSON.stringify(message)));

  return messageHash;
}

/**
 * Validate the header of the request
 * @param {Request} req - The request object
 * @returns {DecodedIdToken} - The decoded token
 */
export async function getDecodedToken(req: Request): Promise<DecodedIdToken> {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    throw new HttpError("Authorization header is missing", 401);
  }
  const idToken = authHeader.split("Bearer ")[1];
  if (!idToken) {
    throw new HttpError("Bearer token is missing", 401);
  }
  const decodedToken = await admin.auth().verifyIdToken(idToken, true);
  if (!decodedToken.email_verified) {
    throw new HttpError("Email not verified", 403);
  }
  if (decodedToken.subDomain) {
    throw new HttpError(
      "One subdomain already claimed with this email address",
      403,
    );
  }

  return decodedToken;
}

/**
 * Check if a user exists by email
 * @param {Request} req - The request object
 * @returns {void} - The user
 */
export async function checkUserByEmail(req: Request): Promise<void> {
  const user = await admin
    .auth()
    .getUserByEmail(req.body.email)
    .catch((reason) => {
      if (reason.code === "auth/user-not-found") {
        return null;
      }
      throw new HttpError(reason.message, 403);
    });
  if (user?.customClaims?.subDomain) {
    throw new HttpError(
      "One subdomain already claimed with this email address",
      403,
    );
  }
}

/**
 * Async handler for express routes
 * @returns {Function} - The async handler
 */
export const asyncHandler = (
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) => {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      await handler(req, res, next);
    } catch (error) {
      next(error);
    }
  };
};

const defaultTypes = {
  Transaction: [
    { name: "name", type: "string" },
    { name: "email", type: "string" },
  ],
};
export function buildTypedData(
  message: Record<string, string>,
  types: Record<string, { name: string; type: string }[]> = defaultTypes,
) {
  /* Representative domain for the Name Service, this is a placeholder */
  const domain = {
    name: "Nodle Name Service",
    version: "1",
    chainId: Number(process.env.L2_CHAIN_ID!),
  };

  const domainTypes = {
    EIP712Domain: [
      { name: "name", type: "string" },
      { name: "version", type: "string" },
      { name: "chainId", type: "uint256" },
    ],
  };

  const primaryType = Object.keys(types)?.[0] || "Transaction";

  return { types: { ...domainTypes, ...types }, domain, message, primaryType };
}
