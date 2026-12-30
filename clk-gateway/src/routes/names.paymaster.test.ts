import request from "supertest";

const sendPaymasterNameServiceWrite = jest.fn();
const fetchZyfiSponsored = jest.fn();
const sendTransaction = jest.fn();
const wait = jest.fn();

jest.mock("../sendNameServiceWrite", () => ({
  sendPaymasterNameServiceWrite,
}));

const expires = jest.fn();
const resolve = jest.fn();

jest.mock("../textRecordAuthorization", () => ({
  consumeTextRecordNonce: jest.fn(),
  createTextRecordMessage: jest.fn(),
  verifyTextRecordSignature: jest.fn(),
}));

jest.mock("firebase-admin", () => ({
  __esModule: true,
  default: {
    firestore: () => ({ runTransaction: (run: any) => run({}) }),
  },
}));

jest.mock("../sponsoredWriteQuota", () => ({
  reserveSponsoredWrite: jest.fn(),
}));

jest.mock("../setup", () => ({
  indexerUrl: "https://indexer.nodleprotocol.io",
  clickNSDomain: "clk",
  nodleNSDomain: "nodl",
  parentTLD: "eth",
  clickNameServiceContract: { expires },
  nodleNameServiceContract: { expires },
  nameServiceContracts: {
    clk: { expires, resolve },
    nodl: { expires, resolve },
  },
  l1Provider: {},
  l2Wallet: { sendTransaction },
  paymasterAddress: "0xb253528104D8C23eE14647410deDf70A9092bfFE",
  zyfiSponsoredUrl: new URL(
    "https://api.zyfi.org/api/erc20_sponsored_paymaster/v1",
  ),
  buildNameServiceRegisterCall: (
    owner: string,
    name: string,
    subdomain: string,
  ) => ({
    to:
      subdomain === "nodl"
        ? "0x9741565272C7B29574c88ed2eBDF15BFE9C04612"
        : "0xF3271B61291C128F9dA5aB208311d8CF8E2Ba5A9",
    data: `register:${owner}:${name}`,
  }),
  buildNameServiceSetTextRecordCall: (
    name: string,
    subdomain: string,
    key: string,
    value: string,
  ) => ({
    to:
      subdomain === "nodl"
        ? "0x9741565272C7B29574c88ed2eBDF15BFE9C04612"
        : "0xF3271B61291C128F9dA5aB208311d8CF8E2Ba5A9",
    data: `text:${name}:${key}:${value}`,
  }),
  buildZyfiRegisterRequest: jest.fn(),
  buildZyfiSetTextRecordRequest: jest.fn(),
}));

jest.mock("../reservedHashes", () => []);

jest.mock("../interfaces", () => ({
  CLICK_RESOLVER_INTERFACE: {},
}));

jest.mock("../helpers", () => ({
  asyncHandler: (fn: any) => (req: any, res: any, next: any) => {
    try {
      const result = fn(req, res, next);
      if (result && typeof result.catch === "function") {
        return result.catch(next);
      }
      return result;
    } catch (error) {
      next(error);
    }
  },
  buildTypedData: jest.fn(() => ({})),
  fetchZyfiSponsored,
  isOffchainLookupError: jest.fn(),
  isParsableError: jest.fn(),
  validateSignature: jest.fn(() => true),
}));

import express from "express";
import namesRouter from "./names";

const app = express();
app.use(express.json());
app.use("/name", namesRouter);
app.use((err: any, req: any, res: any, next: any) => {
  if (err.statusCode) {
    res.status(err.statusCode).json({ error: err.message });
  } else {
    res.status(500).json({ error: "Internal server error" });
  }
});

describe("paymaster writes", () => {
  beforeEach(() => {
    sendPaymasterNameServiceWrite.mockReset();
    fetchZyfiSponsored.mockReset();
    sendTransaction.mockReset();
    wait.mockReset();
    expires.mockReset();
    expires.mockResolvedValue(0n);
    resolve.mockResolvedValue("0x0000000000000000000000000000000000000001");
    wait.mockResolvedValue({ status: 1, hash: "0xabc123" });
    sendPaymasterNameServiceWrite.mockResolvedValue({ wait });
  });

  test("POST /name/register uses the paymaster and keeps the ZyFi success body", async () => {
    const response = await request(app)
      .post("/name/register")
      .send({
        name: "jordan.nodl.eth",
        signature: "0x1234",
        owner: "0x0000000000000000000000000000000000000001",
      })
      .expect(200);

    expect(sendPaymasterNameServiceWrite).toHaveBeenCalledWith(
      "0x9741565272C7B29574c88ed2eBDF15BFE9C04612",
      "register:0x0000000000000000000000000000000000000001:jordan",
    );
    expect(fetchZyfiSponsored).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(response.body).toEqual({
      txHash: "0xabc123",
      name: "jordan.nodl.eth",
    });
  });

  test("POST /name/register returns 409 when the name is already registered", async () => {
    expires.mockResolvedValue(BigInt(Math.floor(Date.now() / 1000) + 3600));

    const response = await request(app)
      .post("/name/register")
      .send({
        name: "jordan.nodl.eth",
        signature: "0x1234",
        owner: "0x0000000000000000000000000000000000000001",
      })
      .expect(409);

    expect(response.body).toEqual({ error: "Name already registered" });
    expect(sendPaymasterNameServiceWrite).not.toHaveBeenCalled();
    expect(fetchZyfiSponsored).not.toHaveBeenCalled();
  });

  test("POST /name/set-text-record uses the paymaster and keeps the ZyFi success body", async () => {
    const response = await request(app)
      .post("/name/set-text-record")
      .send({
        name: "jordan.nodl.eth",
        key: "avatar",
        value: "https://example.com/a.png",
        signature: "0x1234",
        owner: "0x0000000000000000000000000000000000000001",
      })
      .expect(200);

    expect(sendPaymasterNameServiceWrite).toHaveBeenCalledWith(
      "0x9741565272C7B29574c88ed2eBDF15BFE9C04612",
      "text:jordan:avatar:https://example.com/a.png",
    );
    expect(fetchZyfiSponsored).not.toHaveBeenCalled();
    expect(response.body).toEqual({
      txHash: "0xabc123",
      key: "avatar",
      value: "https://example.com/a.png",
    });
  });
});
