# NODL Bridge Multi-Chain Indexer

SubQuery multi-chain project for indexing NODL token bridge events between Ethereum L1 and zkSync Era L2.

## Overview

This project indexes bridge events from both networks into a single database, allowing you to query bridge activity across both chains from a single GraphQL endpoint.

### Indexed Events

**Ethereum L1:**
- `DepositInitiated` - When a deposit is initiated on L1
- `WithdrawalFinalized` - When a withdrawal from L2 is finalized on L1
- `ClaimedFailedDeposit` - When a failed deposit is claimed back

**zkSync Era L2:**
- `DepositFinalized` - When a deposit from L1 is finalized on L2
- `WithdrawalInitiated` - When a withdrawal is initiated on L2

## Local setup

Use Node.js 22, npm and Docker Compose v2. Run from this directory.

```sh
npm ci
npm run codegen
npm run build
docker compose up
```

The Ethereum withdrawal handler uses `ZKSYNC_MAINNET_RPC` and switches to
`ZKSYNC_FALLBACK_RPC` on rate limits. Both default to the public Era RPC.
To use a separate provider, put these two keys in a private, untracked
`.env` in this directory after building. SubQuery reads it at runtime from
`/app/.env`. Keep secrets out of build inputs, manifests and logs.
These options do not change the networks in the indexing manifests.

The GraphQL playground will be available at [http://localhost:3000](http://localhost:3000)

## Project Structure

- `schema.graphql` - GraphQL schema defining BridgeDeposit and BridgeWithdrawal entities
- `project-ethereum.ts` - L1 (Ethereum) project manifest
- `project-zksync.ts` - L2 (zkSync) project manifest
- `subquery-multichain.yaml` - Multi-chain manifest listing both projects
- `src/mappings/bridge.ts` - Bridge event handlers with ID consistency logic
- `abis/` - Contract ABIs for both bridges

## Multi-Chain Configuration

This project uses SubQuery's multi-chain feature:
- Two separate indexer nodes (one per chain)
- Shared database schema: `bridge-multichain`
- Both indexers write to the same PostgreSQL database
- Single GraphQL endpoint queries data from both chains

## Querying bridge data

<!-- cspell:words metadatas -->

```graphql
{
  _metadatas { nodes { chain lastProcessedHeight targetHeight } }
  bridgeDeposits(first: 10, orderBy: TIMESTAMP_DESC) {
    nodes { id senderId receiverId amount status l1TransactionHash l2TransactionHash finalizedAt }
  }
  bridgeWithdrawals(first: 10, orderBy: TIMESTAMP_DESC) {
    nodes { id senderId receiverId amount status batchNumber messageIndex finalizedAt }
  }
}
```

Both entities use the L2 transaction hash as the ID. For deposits, the L1
hash can be null until the Ethereum indexer processes the initiation event.

## Contract Addresses

- **L1 Bridge (Ethereum)**: `0x2d02b651ea9630351719c8c55210e042e940d69a`
- **L2 Bridge (zkSync)**: `0x2c1B65dA72d5Cf19b41dE6eDcCFB7DD83d1B529E`

## Start Blocks

- **Ethereum L1**: Block 23635689
- **zkSync L2**: Block 65260492

## Development

- `npm run codegen` - Generate TypeScript types from schema and ABIs
- `npm run build` - Build the project
- `npm run dev` - Run codegen, build, and start Docker services
- `npm run test` - Run tests

## Publishing

To publish to SubQuery Network:

```bash
npm run publish
```

This will publish both project manifests to IPFS as a single multi-chain project.

