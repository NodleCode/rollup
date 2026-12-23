import { l2Wallet, paymasterAddress } from "./setup";
import { buildGeneralPaymasterTx } from "./paymasterTx";

export async function sendPaymasterNameServiceWrite(to: string, data: string) {
  if (!paymasterAddress) {
    throw new Error("PAYMASTER_ADDR is not set");
  }

  const tx = buildGeneralPaymasterTx(paymasterAddress, {
    from: l2Wallet.address,
    to,
    data,
  });
  const gasLimit = await l2Wallet.estimateGas(tx);
  return l2Wallet.sendTransaction({ ...tx, gasLimit });
}
