import request from "supertest";
import { Wallet } from "ethers";

const NOW = 1_800_000_000_000;
const nonces = new Map<string, number>();
const sendPaymasterNameServiceWrite = jest.fn();

// Serializes transactions, as Firestore does for conflicting ones.
let transactionQueue: Promise<unknown> = Promise.resolve();
const snapshot = (id: string) => ({ get: () => nonces.get(id) });
const firestore = {
  collection: () => ({
    doc: (id: string) => ({ id, get: async () => snapshot(id) }),
  }),
  runTransaction: (run: (transaction: unknown) => Promise<void>) => {
    const result = transactionQueue.then(() =>
      run({
        get: async (ref: { id: string }) => snapshot(ref.id),
        set: (ref: { id: string }, data: { nonce: number }) =>
          nonces.set(ref.id, data.nonce),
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
  paymasterAddress: "0xb253528104D8C23eE14647410deDf70A9092bfFE",
  buildNameServiceSetTextRecordCall: (...args: string[]) => ({
    to: "0x9741565272C7B29574c88ed2eBDF15BFE9C04612",
    data: args.join(":"),
  }),
}));

import express from "express";
import { HttpError } from "../types";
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

async function sign(body = record) {
  const { body: message } = await request(app)
    .post("/name/set-text-record/message")
    .send(body)
    .expect(200);
  const { EIP712Domain, ...types } = message.types;
  return owner.signTypedData(message.domain, types, message.message);
}

const write = (signature: string, body = record) =>
  request(app)
    .post("/name/set-text-record")
    .send({ ...body, owner: owner.address, signature });

describe("text record authorization", () => {
  let now: jest.SpyInstance;

  beforeAll(() => {
    process.env.L2_CHAIN_ID = "324";
  });

  beforeEach(() => {
    now = jest.spyOn(Date, "now").mockReturnValue(NOW);
    nonces.clear();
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
});
