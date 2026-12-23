const estimateGas = jest.fn();
const sendTransaction = jest.fn();

jest.mock("./setup", () => ({
  paymasterAddress: "0xb253528104D8C23eE14647410deDf70A9092bfFE",
  l2Wallet: {
    address: "0x728d45b9A81d84DEC7b75B5A8c01c42BCc496C43",
    estimateGas,
    sendTransaction,
  },
}));

import { sendPaymasterNameServiceWrite } from "./sendNameServiceWrite";

describe("sendPaymasterNameServiceWrite", () => {
  beforeEach(() => {
    estimateGas.mockReset();
    sendTransaction.mockReset();
  });

  test("estimates gas and sends a general-flow paymaster transaction", async () => {
    estimateGas.mockResolvedValue(210000n);
    sendTransaction.mockResolvedValue({ hash: "0xabc" });

    const response = await sendPaymasterNameServiceWrite(
      "0x9741565272C7B29574c88ed2eBDF15BFE9C04612",
      "0x1234",
    );

    expect(estimateGas).toHaveBeenCalledTimes(1);
    const estimated = estimateGas.mock.calls[0][0];
    expect(estimated.from).toBe("0x728d45b9A81d84DEC7b75B5A8c01c42BCc496C43");
    expect(estimated.to).toBe("0x9741565272C7B29574c88ed2eBDF15BFE9C04612");
    expect(estimated.data).toBe("0x1234");
    expect(estimated.customData.paymasterParams.paymaster).toBe(
      "0xb253528104D8C23eE14647410deDf70A9092bfFE",
    );
    expect(sendTransaction).toHaveBeenCalledWith({
      ...estimated,
      gasLimit: 210000n,
    });
    expect(response).toEqual({ hash: "0xabc" });
  });
});
