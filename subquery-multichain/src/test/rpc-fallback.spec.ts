import fetch, { Response } from "node-fetch";
import {
  getBlockTransactionCountByNumber,
  getBlockTransactionCountsByNumbers,
  getL2TransactionHashByBatchAndIndex,
  rpcEndpoint,
} from "../utils/zksync-rpc";

jest.mock("node-fetch", () => jest.fn());
const request = jest.mocked(fetch);
const primary = "https://primary.invalid/private-key";
const fallback = "https://secondary.invalid/secret-token";
const originalEnv = process.env;
const log = { warn: jest.fn(), info: jest.fn() };

function response(data: unknown, status = 200): Response {
  return { status, ok: status === 200, json: async () => data } as Response;
}

beforeEach(() => {
  process.env = { ...originalEnv, ZKSYNC_FALLBACK_RPC: fallback };
  (global as any).logger = log;
  jest.resetAllMocks();
});

afterEach(() => {
  process.env = originalEnv;
});

it("reads both endpoints at runtime and falls back to the public RPC", () => {
  process.env.ZKSYNC_MAINNET_RPC = primary;
  expect(rpcEndpoint("ZKSYNC_MAINNET_RPC")).toBe(primary);
  expect(rpcEndpoint("ZKSYNC_FALLBACK_RPC")).toBe(fallback);
  delete process.env.ZKSYNC_FALLBACK_RPC;
  expect(rpcEndpoint("ZKSYNC_FALLBACK_RPC")).toBe(
    "https://mainnet.era.zksync.io"
  );
});

it("switches after an HTTP 429 without logging either URL", async () => {
  request
    .mockResolvedValueOnce(response(null, 429))
    .mockResolvedValueOnce(response({ result: "0x10" }));
  await expect(getBlockTransactionCountByNumber(1, primary)).resolves.toBe(16);
  expect(request.mock.calls.map(([url]) => url)).toEqual([primary, fallback]);
  expect(JSON.stringify(log.warn.mock.calls)).not.toMatch(
    /private-key|secret-token/
  );
});

it("retries a rate-limited batch in order and keeps the fallback for subsequent chunks", async () => {
  request
    .mockResolvedValueOnce(
      response([{ id: 1, error: { message: "quota exceeded" } }])
    )
    .mockResolvedValueOnce(
      response([
        { id: 2, result: "0x5" },
        { id: 1, result: "0x3" },
      ])
    )
    .mockResolvedValueOnce(response([{ id: 1, result: "0x0" }]));
  await expect(
    getBlockTransactionCountsByNumbers([1, 2, 3], primary, 2)
  ).resolves.toEqual([3, 5, 0]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    primary,
    fallback,
    fallback,
  ]);
});

it("rejects duplicate response IDs instead of associating the wrong transaction", async () => {
  request.mockResolvedValueOnce(
    response([
      { id: 1, result: "0x1" },
      { id: 1, result: "0x2" },
    ])
  );
  await expect(
    getBlockTransactionCountsByNumbers([1, 2], primary)
  ).rejects.toThrow("Invalid transaction count");
});

it("keeps provider errors out of withdrawal logs when retries run out", async () => {
  request
    .mockResolvedValueOnce(
      response({ error: { message: "rate limit " + primary } })
    )
    .mockRejectedValueOnce(new Error("request to " + fallback + " failed"));
  await expect(
    getL2TransactionHashByBatchAndIndex(42, 0, primary, 2)
  ).resolves.toBeNull();
  expect(request).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(log.warn.mock.calls)).not.toMatch(
    /private-key|secret-token/
  );
});
