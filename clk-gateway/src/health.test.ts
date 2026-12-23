import { readGatewayHealth } from "./health";

describe("readGatewayHealth", () => {
  test("returns the proved offset batch without decoding the L1 commit", async () => {
    const health = await readGatewayHealth({
      getL1BatchNumber: async () => 522046,
      getL1BatchDetails: async (batchNumber) => ({
        commitTxHash: "0xcommit",
        proveTxHash: "0xprove",
        rootHash: `0x${batchNumber.toString(16)}`,
      }),
      getL1BlockNumber: async () => 1,
      batchQueryOffset: 10,
    });

    expect(health).toEqual({
      batchNumber: "522036",
      batchHash: `0x${(522036).toString(16)}`,
      status: "ok",
    });
  });

  test("fails when the offset batch is not proved", async () => {
    await expect(
      readGatewayHealth({
        getL1BatchNumber: async () => 20,
        getL1BatchDetails: async () => ({
          commitTxHash: "0xcommit",
          rootHash: "0xabc",
        }),
        getL1BlockNumber: async () => 1,
        batchQueryOffset: 10,
      }),
    ).rejects.toThrow("Batch 10 is not proved");
  });
});
