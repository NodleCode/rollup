import { Interface } from "ethers";

// L1 Contract
export const ZKSYNC_DIAMOND_INTERFACE = new Interface([
  `function commitBatchesSharedBridge(
        uint256 _chainId,
        uint256 _processBatchFrom,
        uint256 _processBatchTo,
        bytes calldata
  )`,
  `function l2LogsRootHash(uint256 _batchNumber) external view returns (bytes32)`,
  `function storedBatchHash(uint256) public view returns (bytes32)`,
  `event BlockCommit(uint256 indexed batchNumber, bytes32 indexed batchHash, bytes32 indexed commitment)`,
]);

// L1 Contract
export const CLICK_RESOLVER_INTERFACE = new Interface([
  "function resolve(bytes calldata _name, bytes calldata _data) external view returns (bytes memory)",
  "function resolveWithProof(bytes memory _response, bytes memory _extraData) external view returns (bytes memory)",
  "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
  "error UnsupportedSelector(bytes4 selector)",
  "error InvalidStorageProof()",
]);

export const RESOLVER_ADDRESS_SELECTOR = "0x3b3b57de";

// L2 Contract
export const NAME_SERVICE_INTERFACE = new Interface([
  "function expires(uint256 key) public view returns (uint256)",
  "function register(address to, string memory name)",
  "function resolve(string memory name) external view returns (address)",
  "function getTextRecord(string memory name, string memory key) external view returns (string memory)",
  "function setTextRecord(string memory name, string memory key, string memory value) external",
  "error NameExpired(address oldOwner, uint256 expiredAt)",
  "error NameAlreadyExists(address owner, uint256 expiresAt)",
  "error ERC721NonexistentToken(uint256 tokenId)",
]);
