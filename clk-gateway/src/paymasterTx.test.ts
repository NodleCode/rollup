import { hexlify } from "ethers";
import { utils } from "zksync-ethers";
import { buildGeneralPaymasterTx } from "./paymasterTx";

const paymaster = "0xb253528104D8C23eE14647410deDf70A9092bfFE";
const from = "0x728d45b9A81d84DEC7b75B5A8c01c42BCc496C43";
const to = "0x9741565272C7B29574c88ed2eBDF15BFE9C04612";
const data = "0x32434a2e";

describe("buildGeneralPaymasterTx", () => {
  test("attaches BondTreasuryPaymaster general-flow params", () => {
    const tx = buildGeneralPaymasterTx(paymaster, { from, to, data });

    expect(tx.from).toBe(from);
    expect(tx.to).toBe(to);
    expect(tx.data).toBe(data);
    expect(tx.value).toBe(0);
    expect(tx.customData.gasPerPubdata).toBe(
      utils.DEFAULT_GAS_PER_PUBDATA_LIMIT,
    );
    expect(tx.customData.paymasterParams).toEqual(
      utils.getPaymasterParams(paymaster, {
        type: "General",
        innerInput: "0x",
      }),
    );
    expect(tx.customData.paymasterParams.paymaster).toBe(paymaster);
    expect(
      hexlify(tx.customData.paymasterParams.paymasterInput).startsWith(
        "0x8c5a3445",
      ),
    ).toBe(true);
  });
});
