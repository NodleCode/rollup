import express, { NextFunction, Request, Response } from "express";
import { query, body, matchedData, validationResult } from "express-validator";
import cors from "cors";
import {
  keccak256,
  toBigInt,
  toUtf8Bytes,
  getAddress,
  isHexString,
  ZeroAddress,
  isAddress,
} from "ethers";
import { HttpError } from "./types";
import {
  CLICK_RESOLVER_INTERFACE,
  RESOLVER_ADDRESS_SELECTOR,
  NAME_SERVICE_INTERFACE,
} from "./interfaces";
import {
  toLengthPrefixedBytes,
  isParsableError,
  isOffchainLookupError,
} from "./helpers";
import admin from "firebase-admin";
import {
  port,
  l1Provider,
  l2Provider,
  l2Wallet,
  resolverContract,
  batchQueryOffset,
  clickNSDomain,
  nodleNSDomain,
  parentTLD,
  zyfiSponsoredUrl,
  paymasterAddress,
  buildNameServiceRegisterCall,
  buildZyfiRegisterRequest,
  nameServiceContracts,
} from "./setup";
import { fetchZyfiSponsored } from "./helpers";
import { readGatewayHealth } from "./health";
import {
  assertNameAvailable,
  isNameAlreadyExistsError,
  nameAlreadyRegisteredError,
} from "./nameAvailability";
import { sendPaymasterNameServiceWrite } from "./sendNameServiceWrite";
import reservedHashes from "./reservedHashes";
import namesRouter from "./routes/names";
import resolveRouter from "./routes/resolve";

const app = express();
// CCIP-Read clients (and the ENS app) often POST with Content-Type: text/plain
// to avoid triggering a CORS preflight. Parse JSON regardless of content type.
app.use(express.json({ type: ["application/json", "text/plain"] }));

const corsOptions = {
  origin: "*",
  methods: ["GET", "POST", "OPTIONS", "PUT", "DELETE"],
  allowedHeaders: ["Content-Type", "Authorization"],
};
app.use(cors(corsOptions));

// Health endpoint to check the status of L1 and L2 connections.
// The service stays behind the latest batch by SAFE_BATCH_QUERY_OFFSET so the
// reported batch is already committed and proved. The batch hash comes from
// L2 batch details.
app.get("/health", async (req: Request, res: Response) => {
  try {
    const health = await readGatewayHealth({
      getL1BatchNumber: () => l2Provider.getL1BatchNumber(),
      getL1BatchDetails: (batchNumber) =>
        l2Provider.getL1BatchDetails(batchNumber),
      getL1BlockNumber: () => l1Provider.getBlockNumber(),
      batchQueryOffset,
    });

    res.status(200).send(health);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    res.status(500).send({ error: errorMessage });
  }
});

app.get(
  "/expiryL2",
  query("name").isString().withMessage("Name is required and must be a string"),
  query("subdomain").default("clk").isString(),
  async (req: Request, res: Response) => {
    try {
      const result = validationResult(req);
      if (!result.isEmpty()) {
        res.status(400).json(result.array());
        return;
      }
      const name = matchedData(req).name;
      const subdomain = matchedData(req).subdomain;
      const nameServiceContract = nameServiceContracts[subdomain];
      const nameHash = keccak256(toUtf8Bytes(name));
      const key = toBigInt(nameHash);

      const epoch = await nameServiceContract.expires(nameHash);
      const expires = new Date(Number(epoch) * 1000).toISOString();

      res.status(200).send({
        expires,
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      res.status(500).send({ error: errorMessage });
    }
  },
);

app.get(
  "/resolveL2",
  query("name").isString().withMessage("Name is required and must be a string"),
  query("subdomain").default("clk").isString(),
  async (req: Request, res: Response) => {
    try {
      const result = validationResult(req);
      if (!result.isEmpty()) {
        res.status(400).json(result.array());
        return;
      }
      const name = matchedData(req).name;
      const subdomain = matchedData(req).subdomain;
      console.log(`Subdomain: ${subdomain}`);
      const nameServiceContract = nameServiceContracts[subdomain];
      const owner = await nameServiceContract.resolve(name);

      res.status(200).send({
        owner,
      });
    } catch (error) {
      if (isParsableError(error)) {
        const decodedError = NAME_SERVICE_INTERFACE.parseError(error.data);
        if (decodedError !== null && typeof decodedError.name === "string") {
          if (decodedError.name === "ERC721NonexistentToken") {
            res.status(404).send({ error: "Name not found" });
            return;
          }
          if (decodedError.name === "NameExpired") {
            res.status(410).send({ error: "Name expired" });
            return;
          }
        }
      }
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      res.status(500).send({ error: errorMessage });
    }
  },
);

app.post(
  "/resolveL1",
  body("name")
    .isFQDN()
    .withMessage("Name must be a fully qualified domain name")
    .custom((name) => {
      const [sub, domain, tld] = name.split(".");
      if (
        [
          `${clickNSDomain}.${parentTLD}`,
          `${nodleNSDomain}.${parentTLD}`,
        ].includes(`${domain}.${tld}`)
      ) {
        return false;
      }
      return true;
    })
    .withMessage("Invalid domain or tld"),
  async (req: Request, res: Response) => {
    try {
      const result = validationResult(req);
      if (!result.isEmpty()) {
        res.status(400).json(result.array());
        return;
      }
      const name = matchedData(req).name;

      const parts = name.split(".");
      const [sub, domain, tld] = parts;

      const encodedFqdn = toLengthPrefixedBytes(sub, domain, tld);

      const owner = await resolverContract.resolve(
        encodedFqdn,
        RESOLVER_ADDRESS_SELECTOR,
      );

      res.status(200).send({
        owner,
      });
    } catch (error) {
      if (isParsableError(error)) {
        const decodedError = CLICK_RESOLVER_INTERFACE.parseError(error.data);
        if (isOffchainLookupError(decodedError)) {
          const { sender, urls, callData, callbackFunction, extraData } =
            decodedError.args;
          res.status(200).send({
            OffchainLookup: {
              sender,
              urls,
              callData,
              callbackFunction,
              extraData,
            },
          });
          return;
        }
      }
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      res.status(500).send({ error: errorMessage });
    }
  },
);

app.post(
  "/resolveWithProofL1",
  [
    body("proof")
      .isString()
      .custom((proof) => {
        return isHexString(proof);
      })
      .withMessage("Proof must be a hex string"),
    body("key")
      .isString()
      .custom((key) => {
        return isHexString(key, 32);
      })
      .withMessage("Key must be a 32 bytes hex string"),
  ],
  async (req: Request, res: Response) => {
    try {
      const result = validationResult(req);
      if (!result.isEmpty()) {
        res.status(400).json(result.array());
        return;
      }
      const data = matchedData(req);
      const rawOwner = await resolverContract.resolveWithProof(
        data.proof,
        data.key,
      );
      const owner = getAddress("0x" + rawOwner.slice(26));
      if (owner === ZeroAddress) {
        res
          .status(404)
          .send({ error: "Owner not found or not yet proved to L1" });
        return;
      }

      res.status(200).send({
        owner,
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      res.status(500).send({ error: errorMessage });
    }
  },
);

app.post(
  "/registerL2",
  [
    body("name")
      .isLowercase()
      .withMessage("Name must be a lowercase string")
      .isFQDN()
      .withMessage("Name must be a fully qualified domain name")
      .custom((name) => {
        const [sub, domain, tld] = name.split(".");
        if (
          ![
            `${clickNSDomain}.${parentTLD}`,
            `${nodleNSDomain}.${parentTLD}`,
          ].includes(`${domain}.${tld}`)
        ) {
          return false;
        }

        const subHash = keccak256(toUtf8Bytes(sub));
        if (reservedHashes.includes(subHash)) {
          return false;
        }

        return true;
      })
      .withMessage("Invalid domain or tld or reserved subdomain"),
    body("owner")
      .isString()
      .custom((owner) => {
        return isAddress(owner);
      })
      .withMessage("Owner must be a valid Ethereum address"),
  ],
  async (req: Request, res: Response) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader) {
        res.status(401).json({ error: "Authorization header is missing" });
        return;
      }
      const idToken = authHeader.split("Bearer ")[1];
      if (!idToken) {
        res.status(401).json({ error: "Bearer token is missing" });
        return;
      }
      const decodedToken = await admin.auth().verifyIdToken(idToken, true);
      if (!decodedToken.email_verified) {
        res.status(403).json({ error: "Email not verified" });
        return;
      }
      if (decodedToken.subDomain) {
        res.status(403).json({
          error: "One subdomain already claimed with this email address",
        });
        return;
      }

      const result = validationResult(req);
      if (!result.isEmpty()) {
        res.status(400).json(result.array());
        return;
      }
      const data = matchedData(req);
      const [name, sub] = data.name.split(".");
      if (name.length < 5) {
        throw new Error(
          "Current available subdomain names are limited to those with at least 5 characters",
        );
      }
      const owner = getAddress(data.owner);

      await assertNameAvailable(name, sub);

      let response;
      try {
        if (paymasterAddress) {
          const call = buildNameServiceRegisterCall(owner, name, sub);

          await admin.auth().revokeRefreshTokens(decodedToken.uid);

          response = await sendPaymasterNameServiceWrite(call.to, call.data);
        } else if (zyfiSponsoredUrl) {
          const zyfiRequest = buildZyfiRegisterRequest(owner, name, sub);
          const zyfiResponse = await fetchZyfiSponsored(
            zyfiRequest,
            "register",
          );

          await admin.auth().revokeRefreshTokens(decodedToken.uid);

          response = await l2Wallet.sendTransaction(zyfiResponse.txData);
        } else {
          await admin.auth().revokeRefreshTokens(decodedToken.uid);

          const nameService =
            nameServiceContracts[sub as keyof typeof nameServiceContracts];
          if (!nameService) {
            throw new HttpError("Invalid domain or tld", 400);
          }
          response = await nameService.register(owner, name);
        }

        const receipt = await response.wait();
        if (receipt.status !== 1) {
          throw new Error("Transaction failed");
        }

        await admin
          .auth()
          .setCustomUserClaims(decodedToken.uid, { subDomain: name });
        res.status(200).send({
          txHash: receipt.hash,
        });
        return;
      } catch (error) {
        if (isNameAlreadyExistsError(error)) {
          throw nameAlreadyRegisteredError();
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof HttpError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      const message =
        error && typeof error === "object" && "message" in error
          ? error.message
          : String(error);
      res.status(500).send({ error: message });
    }
  },
);

app.use("/name", namesRouter);
app.use("/resolve", resolveRouter);

app.use((err: Error, req: Request, res: Response, next: NextFunction): void => {
  if (err instanceof HttpError) {
    console.warn(
      `${req.method} ${req.originalUrl} -> ${err.statusCode}: ${err.message}`,
    );
    res.status(err.statusCode).json({ error: err.message });
    return;
  }

  const message = err instanceof Error ? err.message : String(err);
  // Unexpected failures were previously returned to the client but never
  // logged, leaving no server-side trace to debug from.
  console.error(`${req.method} ${req.originalUrl} -> 500: ${message}`);
  if (err instanceof Error && err.stack) {
    console.error(err.stack);
  }
  res.status(500).json({ error: message });
});

// Start server
app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});
