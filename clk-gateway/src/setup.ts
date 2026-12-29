import {
  Contract,
  getAddress,
  JsonRpcProvider as L1Provider,
  Wallet as EthersWallet,
} from "ethers";
import admin from "firebase-admin";
import { initializeApp } from "firebase-admin/app";
import { Provider as L2Provider, Wallet } from "zksync-ethers";
import {
  CLICK_RESOLVER_INTERFACE,
  NAME_SERVICE_INTERFACE,
  ZKSYNC_DIAMOND_INTERFACE,
} from "./interfaces";
import {
  encodeRegisterCall,
  encodeSetTextRecordCall,
} from "./nameServiceWrite";
import { ZyfiSponsoredRequest } from "./types";

import dotenv from "dotenv";

dotenv.config();

const port = process.env.PORT || 8080;
const privateKey = process.env.REGISTRAR_PRIVATE_KEY!;
const l2Provider = new L2Provider(process.env.L2_RPC_URL!);
const l2Wallet = new Wallet(privateKey, l2Provider);
const l1Provider = new L1Provider(process.env.L1_RPC_URL!);
const diamondAddress = process.env.DIAMOND_PROXY_ADDR!;
const indexerUrl =
  process.env.INDEXER_URL || "https://indexer.nodleprotocol.io";

const serviceAccountKey = process.env.SERVICE_ACCOUNT_KEY!;
const serviceAccount = JSON.parse(serviceAccountKey);

initializeApp({
  credential: admin.credential.cert(serviceAccount as admin.ServiceAccount),
});

const diamondContract = new Contract(
  diamondAddress,
  ZKSYNC_DIAMOND_INTERFACE,
  l1Provider,
);
const clickResolverAddress = process.env.RESOLVER_ADDR!;
const resolverContract = new Contract(
  clickResolverAddress,
  CLICK_RESOLVER_INTERFACE,
  l1Provider,
);
const clickNameServiceAddress = process.env.CLICK_NS_ADDR!;
const clickNameServiceContract = new Contract(
  clickNameServiceAddress,
  NAME_SERVICE_INTERFACE,
  l2Wallet,
);
const nodleNameServiceAddress = process.env.NODLE_NS_ADDR!;
const nodleNameServiceContract = new Contract(
  nodleNameServiceAddress,
  NAME_SERVICE_INTERFACE,
  l2Wallet,
);
const batchQueryOffset = Number(process.env.SAFE_BATCH_QUERY_OFFSET!);

const clickNSDomain = process.env.CLICK_NS_DOMAIN!;
const nodleNSDomain = process.env.NODLE_NS_DOMAIN!;
const parentTLD = process.env.PARENT_TLD!;
const zyfiSponsoredUrl = process.env.ZYFI_BASE_URL
  ? new URL(process.env.ZYFI_SPONSORED!, process.env.ZYFI_BASE_URL)
  : null;

// Read once at process start. When unset, writes keep the current ZyFi path.
const paymasterAddress = process.env.PAYMASTER_ADDR
  ? getAddress(process.env.PAYMASTER_ADDR)
  : null;

// --- Signed-gateway UniversalResolver config ---
// The gateway signs EIP-712 Resolution payloads with this key. The address of
// this key must be registered in the L1 UniversalResolver's `isTrustedSigner`
// mapping. Rotation: set a new signer as trusted on-chain, switch env, then
// disable the old one.
const resolverSignerPrivateKey = process.env.RESOLVER_SIGNER_PRIVATE_KEY;
const l1ResolverAddress = process.env.L1_RESOLVER_ADDR;
const l1ChainId = process.env.L1_CHAIN_ID ? Number(process.env.L1_CHAIN_ID) : 1;

// Must match the L1 UniversalResolver's _MAX_SIGNATURE_TTL. Signatures with
// expiresAt > now + MAX_RESOLUTION_SIGNATURE_TTL_SECONDS are rejected on-chain,
// so we fail fast at startup instead of emitting signatures that are guaranteed
// to revert.
const MAX_RESOLUTION_SIGNATURE_TTL_SECONDS = 300;

const resolutionSignatureTtlSeconds = (() => {
  const raw = process.env.RESOLUTION_SIGNATURE_TTL_SECONDS;
  if (raw === undefined || raw === "") return 60;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed))
    throw new Error(
      `Invalid RESOLUTION_SIGNATURE_TTL_SECONDS: "${raw}" is not a finite integer`,
    );
  if (parsed <= 0)
    throw new Error(
      `RESOLUTION_SIGNATURE_TTL_SECONDS must be > 0, got ${parsed}`,
    );
  if (parsed > MAX_RESOLUTION_SIGNATURE_TTL_SECONDS)
    throw new Error(
      `RESOLUTION_SIGNATURE_TTL_SECONDS must be <= ${MAX_RESOLUTION_SIGNATURE_TTL_SECONDS}, got ${parsed}`,
    );
  return parsed;
})();

const resolverSigner = resolverSignerPrivateKey
  ? new EthersWallet(resolverSignerPrivateKey)
  : null;

const zyfiRequestTemplate: ZyfiSponsoredRequest = {
  chainId: Number(process.env.L2_CHAIN_ID!),
  feeTokenAddress: process.env.FEE_TOKEN_ADDR!,
  gasLimit: process.env.GAS_LIMIT!,
  isTestnet: process.env.L2_CHAIN_ID === "300",
  checkNft: false,
  txData: {
    from: l2Wallet.address,
    to: clickNameServiceAddress,
    data: "0x0",
    value: "0",
  },
  sponsorshipRatio: 100,
  replayLimit: 5,
};

const nameServiceAddresses = {
  [clickNSDomain]: clickNameServiceAddress,
  [nodleNSDomain]: nodleNameServiceAddress,
};

const nameServiceContracts = {
  [clickNSDomain]: clickNameServiceContract,
  [nodleNSDomain]: nodleNameServiceContract,
};

const buildNameServiceRegisterCall = (
  owner: string,
  name: string,
  subdomain: keyof typeof nameServiceAddresses,
) => encodeRegisterCall(nameServiceAddresses[subdomain], owner, name);

const buildNameServiceSetTextRecordCall = (
  name: string,
  subdomain: keyof typeof nameServiceAddresses,
  key: string,
  value: string,
) => encodeSetTextRecordCall(nameServiceAddresses[subdomain], name, key, value);

const buildZyfiRegisterRequest = (
  owner: string,
  name: string,
  subdomain: keyof typeof nameServiceAddresses,
) => {
  const encodedRegister = buildNameServiceRegisterCall(
    owner,
    name,
    subdomain,
  ).data;

  const zyfiRequest: ZyfiSponsoredRequest = {
    ...zyfiRequestTemplate,
    txData: {
      ...zyfiRequestTemplate.txData,
      data: encodedRegister,
      to: nameServiceAddresses[subdomain],
    },
  };

  return zyfiRequest;
};

const buildZyfiSetTextRecordRequest = (
  name: string,
  subdomain: keyof typeof nameServiceAddresses,
  key: string,
  value: string,
) => {
  const encodedSetTextRecord = buildNameServiceSetTextRecordCall(
    name,
    subdomain,
    key,
    value,
  ).data;

  const zyfiRequest: ZyfiSponsoredRequest = {
    ...zyfiRequestTemplate,
    txData: {
      ...zyfiRequestTemplate.txData,
      data: encodedSetTextRecord,
      to: nameServiceAddresses[subdomain],
    },
  };

  return zyfiRequest;
};

export {
  batchQueryOffset,
  buildNameServiceRegisterCall,
  buildNameServiceSetTextRecordCall,
  buildZyfiRegisterRequest,
  buildZyfiSetTextRecordRequest,
  clickNameServiceAddress,
  clickNameServiceContract,
  clickNSDomain,
  diamondAddress,
  diamondContract,
  indexerUrl,
  l1Provider,
  l1ChainId,
  l1ResolverAddress,
  l2Provider,
  l2Wallet,
  nameServiceAddresses,
  nameServiceContracts,
  nodleNameServiceAddress,
  nodleNameServiceContract,
  nodleNSDomain,
  parentTLD,
  paymasterAddress,
  port,
  resolutionSignatureTtlSeconds,
  resolverContract,
  resolverSigner,
  zyfiRequestTemplate,
  zyfiSponsoredUrl,
};
