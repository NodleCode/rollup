import { utils } from "zksync-ethers";

export type SponsoredWrite = {
  from: string;
  to: string;
  data: string;
};

export function buildGeneralPaymasterTx(
  paymaster: string,
  write: SponsoredWrite,
) {
  return {
    from: write.from,
    to: write.to,
    data: write.data,
    value: 0,
    customData: {
      gasPerPubdata: utils.DEFAULT_GAS_PER_PUBDATA_LIMIT,
      paymasterParams: utils.getPaymasterParams(paymaster, {
        type: "General",
        innerInput: "0x",
      }),
    },
  };
}
