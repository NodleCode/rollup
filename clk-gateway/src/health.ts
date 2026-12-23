export type BatchDetails = {
  commitTxHash?: string;
  proveTxHash?: string;
  rootHash?: string;
};

export async function readGatewayHealth(deps: {
  getL1BatchNumber: () => Promise<number>;
  getL1BatchDetails: (batchNumber: number) => Promise<BatchDetails>;
  getL1BlockNumber: () => Promise<number>;
  batchQueryOffset: number;
}) {
  const latestBatch = await deps.getL1BatchNumber();
  const batchNumber = latestBatch - deps.batchQueryOffset;
  const details = await deps.getL1BatchDetails(batchNumber);

  if (!details.commitTxHash) {
    throw new Error(`Batch ${batchNumber} is not committed`);
  }
  if (!details.proveTxHash) {
    throw new Error(`Batch ${batchNumber} is not proved`);
  }
  if (!details.rootHash) {
    throw new Error(`Batch ${batchNumber} has no root hash`);
  }

  await deps.getL1BlockNumber();

  return {
    batchNumber: String(batchNumber),
    batchHash: details.rootHash,
    status: "ok" as const,
  };
}
