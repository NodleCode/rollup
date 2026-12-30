import request from "supertest";
import { verifyTypedData, Wallet } from "ethers";

const NOW = 1_800_000_000_000;
const docs = new Map<string, Record<string, unknown>>();
const sendPaymasterNameServiceWrite = jest.fn();
const resolve = jest.fn();
const clickContract = { resolve: jest.fn(), setTextRecord: jest.fn() };
const nodleContract = {
  resolve,
  setTextRecord: jest.fn(),
  expires: async () => 0n,
};
let paymasterAddress: string | null;

// Serializes transactions, as Firestore does for conflicting ones.
let transactionQueue: Promise<unknown> = Promise.resolve();
const snapshot = (id: string) => ({
  get: (field: string) => docs.get(id)?.[field],
});
const firestore = {
  collection: () => ({
    doc: (id: string) => ({ id, get: async () => snapshot(id) }),
  }),
  runTransaction: (run: (transaction: unknown) => Promise<void>) => {
    const result = transactionQueue.then(() =>
      run({
        get: async (ref: { id: string }) => snapshot(ref.id),
        set: (ref: { id: string }, data: Record<string, unknown>) =>
          docs.set(ref.id, data),
      }),
    );
    transactionQueue = result.catch(() => {});
    return result;
  },
};

jest.mock("firebase-admin", () => ({
  __esModule: true,
  default: { firestore: () => firestore },
}));

jest.mock("../sendNameServiceWrite", () => ({ sendPaymasterNameServiceWrite }));

jest.mock("../setup", () => ({
  clickNSDomain: "clk",
  nodleNSDomain: "nodl",
  parentTLD: "eth",
  clickNameServiceContract: clickContract,
  nodleNameServiceContract: nodleContract,
  nameServiceContracts: { clk: clickContract, nodl: nodleContract },
  get paymasterAddress() {
    return paymasterAddress;
  },
  zyfiSponsoredUrl: null,
  buildNameServiceRegisterCall: (...args: string[]) => ({
    to: "0x9741565272C7B29574c88ed2eBDF15BFE9C04612",
    data: args.join(":"),
  }),
  buildNameServiceSetTextRecordCall: (...args: string[]) => ({
    to: "0x9741565272C7B29574c88ed2eBDF15BFE9C04612",
    data: args.join(":"),
  }),
}));

import express from "express";
import { HttpError } from "../types";
import { DAILY_SPONSORED_WRITES_PER_OWNER } from "../sponsoredWriteQuota";
import namesRouter from "./names";

const app = express();
app.use(express.json());
app.use("/name", namesRouter);
app.use((err: any, req: any, res: any, next: any) => {
  res
    .status(err instanceof HttpError ? err.statusCode : 500)
    .json({ error: err.message });
});

const owner = Wallet.createRandom();
const record = { name: "jordan.nodl.eth", key: "avatar", value: "first" };

async function sign(body = record, signer: { signTypedData: any } = owner) {
  const { body: message } = await request(app)
    .post("/name/set-text-record/message")
    .send(body)
    .expect(200);
  const { EIP712Domain, ...types } = message.types;
  return signer.signTypedData(message.domain, types, message.message);
}

const write = (signature: string, body = record, signer = owner.address) =>
  request(app)
    .post("/name/set-text-record")
    .send({ ...body, owner: signer, signature });

describe("text record authorization", () => {
  let now: jest.SpyInstance;

  beforeAll(() => {
    process.env.L2_CHAIN_ID = "324";
  });

  beforeEach(() => {
    now = jest.spyOn(Date, "now").mockReturnValue(NOW);
    docs.clear();
    paymasterAddress = "0xb253528104D8C23eE14647410deDf70A9092bfFE";
    resolve.mockReset().mockResolvedValue(owner.address);
    sendPaymasterNameServiceWrite.mockReset().mockResolvedValue({
      wait: async () => ({ status: 1, hash: "0xabc123" }),
    });
  });

  afterEach(() => {
    now.mockRestore();
  });

  test("sponsors a signed write once and rejects its replay", async () => {
    const signature = await sign();

    await write(signature).expect(200);
    await write(signature).expect(403);

    expect(sendPaymasterNameServiceWrite).toHaveBeenCalledTimes(1);
  });

  test("sponsors only one of several concurrent uses of a signature", async () => {
    const signature = await sign();

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => write(signature)),
    );

    expect(responses.filter(({ status }) => status === 200)).toHaveLength(1);
    expect(sendPaymasterNameServiceWrite).toHaveBeenCalledTimes(1);
  });

  test("a value can be set again with a new signature, but not with the old one", async () => {
    const second = { ...record, value: "second" };
    const signature = await sign();

    await write(signature).expect(200);
    await write(await sign(second), second).expect(200);
    await write(signature).expect(403);
    await write(await sign()).expect(200);
  });

  test("messages for different keys can be signed before either is written", async () => {
    const other = { ...record, key: "com.x" };
    const signatures = [await sign(), await sign(other)];

    await write(signatures[0]).expect(200);
    await write(signatures[1], other).expect(200);
  });

  test("accepts a message for at least five minutes and rejects it after ten", async () => {
    const signature = await sign();

    now.mockReturnValue(NOW + 600_000);
    await write(signature).expect(403);
    now.mockReturnValue(NOW + 599_000);
    await write(signature).expect(200);

    now.mockReturnValue(NOW + 299_000);
    const lateInWindow = await sign();
    now.mockReturnValue(NOW + 599_000);
    await write(lateInWindow).expect(200);
  });

  test("rejects a valid signature from a wallet that does not own the name", async () => {
    const stranger = Wallet.createRandom();

    await write(await sign(record, stranger), record, stranger.address).expect(
      403,
    );

    expect(sendPaymasterNameServiceWrite).not.toHaveBeenCalled();
    expect(docs.size).toBe(0);
  });

  test("rejects a used signature replayed with the owner it recovers to", async () => {
    const signature = await sign();
    await write(signature).expect(200);

    const { body: next } = await request(app)
      .post("/name/set-text-record/message")
      .send(record)
      .expect(200);
    const { EIP712Domain, ...types } = next.types;
    const recovered = verifyTypedData(
      next.domain,
      types,
      next.message,
      signature,
    );
    expect(recovered).not.toBe(owner.address);

    await write(signature, record, recovered).expect(403);
    expect(sendPaymasterNameServiceWrite).toHaveBeenCalledTimes(1);
  });

  test("another wallet cannot invalidate the owner's pending signature", async () => {
    const stranger = Wallet.createRandom();
    const pending = await sign();

    await write(await sign(record, stranger), record, stranger.address).expect(
      403,
    );
    await write(pending).expect(200);
  });

  test("a direct write goes to the registry that authorized it", async () => {
    paymasterAddress = null;
    clickContract.resolve.mockResolvedValue(Wallet.createRandom().address);
    nodleContract.setTextRecord.mockResolvedValue({
      wait: async () => ({ status: 1, hash: "0xabc123" }),
    });

    await write(await sign()).expect(200);

    expect(nodleContract.setTextRecord).toHaveBeenCalledWith(
      "jordan",
      record.key,
      record.value,
    );
    expect(clickContract.setTextRecord).not.toHaveBeenCalled();
  });

  test("reports an unregistered name as 404 and an RPC failure as 500", async () => {
    const signature = await sign();

    resolve.mockRejectedValue({ data: "0x7e273289" });
    await write(signature).expect(404);
    resolve.mockRejectedValue(new Error("timeout"));
    await write(signature).expect(500);

    expect(sendPaymasterNameServiceWrite).not.toHaveBeenCalled();
    expect(docs.size).toBe(0);
  });

  describe("daily quota", () => {
    const register = async (signer: {
      address: string;
      signTypedData: any;
    }) => {
      const name = "taylor.nodl.eth";
      const { body: message } = await request(app)
        .post("/name/register/message")
        .send({ name })
        .expect(200);
      const { EIP712Domain, ...types } = message.types;
      const signature = await signer.signTypedData(
        message.domain,
        types,
        message.message,
      );
      return request(app)
        .post("/name/register")
        .send({ name, owner: signer.address, signature });
    };

    const useQuota = async (writes: number) => {
      for (let i = 0; i < writes; i++) {
        await write(await sign()).expect(200);
      }
    };

    test("registrations and text records share it", async () => {
      expect((await register(owner)).status).toBe(200);
      await useQuota(DAILY_SPONSORED_WRITES_PER_OWNER - 1);

      await write(await sign()).expect(429);
      expect((await register(owner)).status).toBe(429);
      expect(sendPaymasterNameServiceWrite).toHaveBeenCalledTimes(
        DAILY_SPONSORED_WRITES_PER_OWNER,
      );

      expect((await register(Wallet.createRandom())).status).toBe(200);
    });

    test("concurrent writes cannot exceed it", async () => {
      await useQuota(DAILY_SPONSORED_WRITES_PER_OWNER - 1);
      const records = ["avatar", "com.x", "email"].map((key) => ({
        ...record,
        key,
      }));
      const signatures = await Promise.all(records.map((r) => sign(r)));

      const responses = await Promise.all(
        records.map((r, i) => write(signatures[i], r)),
      );

      expect(responses.map(({ status }) => status).sort()).toEqual([
        200, 429, 429,
      ]);
    });

    test("resets at midnight UTC, when a rejected signature can be used", async () => {
      const midnight = Date.UTC(2027, 0, 16);
      now.mockReturnValue(midnight - 60_000);
      await useQuota(DAILY_SPONSORED_WRITES_PER_OWNER);
      const signature = await sign();
      await write(signature).expect(429);

      now.mockReturnValue(midnight);
      await write(signature).expect(200);
      await write(signature).expect(403);
    });

    test("a request that still sees the previous day does not reset it", async () => {
      now.mockReturnValue(NOW + 86_400_000);
      await useQuota(DAILY_SPONSORED_WRITES_PER_OWNER - 1);

      now.mockReturnValue(NOW);
      await write(await sign()).expect(200);

      now.mockReturnValue(NOW + 86_400_000);
      await write(await sign()).expect(429);
    });

    test("rejected requests do not use it", async () => {
      const stranger = Wallet.createRandom();
      await write(await sign(record, stranger), record, owner.address).expect(
        403,
      );

      await useQuota(DAILY_SPONSORED_WRITES_PER_OWNER);
    });
  });
});
