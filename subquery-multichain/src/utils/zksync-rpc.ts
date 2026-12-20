import fetch from "node-fetch";

// SubQuery's bundler replaces literal process.env.KEY references with build-time
// values. Look up the key dynamically in the mapping sandbox's runtime .env.
export function rpcEndpoint(key: "ZKSYNC_MAINNET_RPC" | "ZKSYNC_FALLBACK_RPC") {
  return process.env[key] || "https://mainnet.era.zksync.io";
}

/**
 * Check if an error is a rate limit error
 */
function isRateLimitError(error: Error | string): boolean {
  const errorMessage = error instanceof Error ? error.message : error;
  const lowerMessage = errorMessage.toLowerCase();

  return (
    lowerMessage.includes("rate limit") ||
    lowerMessage.includes("too many requests") ||
    lowerMessage.includes("429") ||
    lowerMessage.includes("quota exceeded") ||
    lowerMessage.includes("too many rpc calls")
  );
}

/**
 * Make an RPC request with retry logic and automatic URL fallback on rate limit errors
 * Handles retries, rate limit detection, and URL switching internally
 */
async function makeRpcRequest(
  endpoint: { url: string },
  payload: any,
  retries: number = 3,
  context: string = "RPC call"
): Promise<any> {
  const fallback = rpcEndpoint("ZKSYNC_FALLBACK_RPC");

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const response = await fetch(endpoint.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      // A provider can return plain text on HTTP 429 or a JSON-RPC error
      // inside a successful HTTP batch response.
      if (response.status === 429) throw new Error("rate limit");
      const data = await response.json();
      const results = Array.isArray(data) ? data : [data];
      const errors = results.filter((item) => item?.error);
      if (errors.some((item) => isRateLimitError(JSON.stringify(item.error)))) {
        throw new Error("rate limit");
      }
      if (errors.length || !response.ok) throw new Error("RPC request failed");
      return data;
    } catch (error) {
      if (attempt === retries) break;
      if (isRateLimitError(String(error)) && endpoint.url !== fallback) {
        logger.warn(
          `Rate limit detected in ${context}, switching to fallback RPC`
        );
        endpoint.url = fallback;
        continue;
      }
      logger.warn(
        `Attempt ${attempt}/${retries} failed for ${context}, retrying...`
      );
      await new Promise((resolve) =>
        setTimeout(resolve, 2 ** (attempt - 1) * 1000)
      );
    }
  }

  // Transport errors and RPC bodies may contain credential-bearing URLs.
  throw new Error(`${context} failed after ${retries} attempts`);
}

/**
 * Helper function to make RPC calls with retries
 * Retry logic and URL fallback are handled by makeRpcRequest
 */
async function rpcCall(
  method: string,
  params: any[],
  rpcUrl: string,
  retries: number = 3
): Promise<any> {
  const payload = {
    jsonrpc: "2.0",
    method: method,
    params: params,
    id: 1,
  };

  const responseData = await makeRpcRequest(
    { url: rpcUrl },
    payload,
    retries,
    `RPC call ${method}`
  );

  return responseData?.result;
}

/**
 * Helper function to make batch RPC calls
 * Accepts an array of requests and returns an array of results in the same order
 * Retry logic and URL fallback are handled by makeRpcRequest
 */
async function rpcBatchCall(
  requests: Array<{ method: string; params: any[] }>,
  endpoint: { url: string },
  retries: number = 3
): Promise<any[]> {
  const payload = requests.map((req, index) => ({
    jsonrpc: "2.0",
    method: req.method,
    params: req.params,
    id: index + 1,
  }));

  const responseData = await makeRpcRequest(
    endpoint,
    payload,
    retries,
    "RPC batch call"
  );

  // Handle both single response object and array of responses
  const responses = Array.isArray(responseData) ? responseData : [responseData];

  // Sort responses by id to maintain order
  const sortedResponses = responses.sort((a, b) => (a.id || 0) - (b.id || 0));
  if (
    sortedResponses.length !== requests.length ||
    sortedResponses.some(
      (resp, i) => resp.id !== i + 1 || !/^0x[0-9a-f]+$/i.test(resp.result)
    )
  ) {
    throw new Error("Invalid transaction count batch response");
  }
  return sortedResponses.map((resp) => resp.result);
}

/* Helper functions to get block transaction count and transaction by block number and index */
export async function getBlockTransactionCountByNumber(
  blockNumber: number,
  rpcUrl: string
): Promise<number> {
  const blockHex = `0x${blockNumber.toString(16).toLowerCase()}`;
  const txCountHex = await rpcCall(
    "eth_getBlockTransactionCountByNumber",
    [blockHex],
    rpcUrl
  );
  return parseInt(txCountHex, 16);
}

/**
 * Get transaction counts for multiple blocks in batch RPC calls
 * This is much more efficient than calling getBlockTransactionCountByNumber multiple times
 * Splits into chunks to avoid RPC provider limits (typically 100-200 requests per batch)
 */
export async function getBlockTransactionCountsByNumbers(
  blockNumbers: number[],
  rpcUrl: string,
  chunkSize: number = 100
): Promise<number[]> {
  if (blockNumbers.length === 0) {
    return [];
  }

  const results: number[] = [];

  // Keep a provider switch local to this sweep, including subsequent chunks.
  const endpoint = { url: rpcUrl };
  for (let i = 0; i < blockNumbers.length; i += chunkSize) {
    const chunk = blockNumbers.slice(i, i + chunkSize);
    const requests = chunk.map((blockNumber) => {
      const blockHex = `0x${blockNumber.toString(16).toLowerCase()}`;
      return {
        method: "eth_getBlockTransactionCountByNumber",
        params: [blockHex],
      };
    });

    const chunkResults = await rpcBatchCall(requests, endpoint);
    results.push(...chunkResults.map((count: string) => parseInt(count, 16)));
  }

  return results;
}

/* Helper function to get transaction by block number and index */
export async function getTransactionByBlockNumberAndIndex(
  blockNumber: number,
  index: number,
  rpcUrl: string
): Promise<string | null> {
  const blockHex = `0x${blockNumber.toString(16).toLowerCase()}`;
  const indexHex = `0x${index.toString(16).toLowerCase()}`;
  logger.info(
    `Getting transaction by block number ${blockNumber} and index ${index}`
  );
  const tx = await rpcCall(
    "eth_getTransactionByBlockNumberAndIndex",
    [blockHex, indexHex],
    rpcUrl
  );
  return tx?.hash || null;
}

export async function getL2TransactionHashByBatchAndIndex(
  batchNumber: number,
  txIndex: number,
  rpcUrl: string,
  retries: number = 3
): Promise<string | null> {
  try {
    logger.info(
      `Getting L2 transaction hash for batch ${batchNumber}, index ${txIndex}`
    );

    // Note: zkSync does not provide a direct RPC method to get transaction by batch and index
    // zks_getL1BatchDetails only returns metadata (l1TxCount, l2TxCount) but not transaction hashes
    // We must use zks_getL1BatchBlockRange + eth_getTransactionByBlockNumberAndIndex

    // 1. Get the range of L2 blocks in this batch
    const blockRange = await rpcCall(
      "zks_getL1BatchBlockRange",
      [batchNumber],
      rpcUrl,
      retries
    );

    if (!blockRange || !Array.isArray(blockRange) || blockRange.length !== 2) {
      logger.warn(`Batch ${batchNumber} not found or not yet sealed`);
      return null;
    }

    const startBlock = parseInt(blockRange[0], 16);
    const endBlock = parseInt(blockRange[1], 16);

    logger.info(
      `Batch ${batchNumber} block range: ${blockRange[0]} (${startBlock}) to ${blockRange[1]} (${endBlock})`
    );

    // Get all block numbers in the batch range
    const totalBlocks = endBlock - startBlock + 1;
    const allBlockNumbers: number[] = [];
    for (let blockNum = startBlock; blockNum <= endBlock; blockNum++) {
      allBlockNumbers.push(blockNum);
    }

    logger.info(
      `Getting transaction counts for all ${totalBlocks} blocks in batch ${batchNumber} using batch RPC (will split into chunks if needed)`
    );

    // Get all transaction counts in batch RPC calls (split into chunks to avoid RPC limits)
    const txCounts = await getBlockTransactionCountsByNumbers(
      allBlockNumbers,
      rpcUrl,
      100 // Chunk size: most RPC providers limit batch requests to 100-200
    );

    if (!txCounts || txCounts.length !== allBlockNumbers.length) {
      logger.warn(
        `Failed to get transaction counts for all blocks. Expected ${
          allBlockNumbers.length
        }, got ${txCounts?.length || 0}`
      );
      return null;
    }

    // Calculate total transactions in batch
    const totalTransactions = txCounts.reduce((sum, count) => sum + count, 0);
    logger.info(
      `Batch ${batchNumber} has ${totalTransactions} total transactions across ${allBlockNumbers.length} blocks`
    );

    if (totalTransactions === 0) {
      logger.warn(`Batch ${batchNumber} has no transactions`);
      return null;
    }

    if (txIndex >= totalTransactions) {
      logger.warn(
        `Transaction index ${txIndex} out of range for batch ${batchNumber}. Total transactions: ${totalTransactions}`
      );
      return null;
    }

    // Iterate through all blocks and calculate cumulative offset
    let cumulativeOffset = 0;
    for (let i = 0; i < allBlockNumbers.length; i++) {
      const blockNumber = allBlockNumbers[i];
      const txCount = txCounts[i];

      // Check if our target txIndex falls within this block's range
      if (txIndex >= cumulativeOffset && txIndex < cumulativeOffset + txCount) {
        // This block contains our target index
        const relativeIndex = txIndex - cumulativeOffset;
        logger.info(
          `Target txIndex ${txIndex} found in block ${blockNumber} at relative index ${relativeIndex}`
        );

        const txHash = await getTransactionByBlockNumberAndIndex(
          blockNumber,
          relativeIndex,
          rpcUrl
        );

        if (!txHash) {
          logger.warn(
            `Failed to get transaction hash for block ${blockNumber} at index ${relativeIndex}`
          );
          cumulativeOffset += txCount;
          continue;
        }

        logger.info(
          `Found transaction hash ${txHash} in block ${blockNumber} at relative index ${relativeIndex} (batch index ${txIndex})`
        );
        return txHash;
      }

      cumulativeOffset += txCount;
    }

    logger.warn(
      `Transaction index ${txIndex} out of range for batch ${batchNumber}. Total transactions processed: ${cumulativeOffset}`
    );

    return null;
  } catch (error) {
    logger.warn(
      `Failed to get L2 transaction hash for batch ${batchNumber}, index ${txIndex}: ${error}`
    );

    return null;
  }
}
