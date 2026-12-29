import { NAME_SERVICE_INTERFACE } from "./interfaces";
import {
  encodeRegisterCall,
  encodeSetTextRecordCall,
} from "./nameServiceWrite";

const to = "0x9741565272C7B29574c88ed2eBDF15BFE9C04612";
const owner = "0x0000000000000000000000000000000000000001";

describe("name service calldata", () => {
  test("encodes register for the target name service", () => {
    const call = encodeRegisterCall(to, owner, "jordan");

    expect(call.to).toBe(to);
    expect(call.data).toBe(
      NAME_SERVICE_INTERFACE.encodeFunctionData("register", [owner, "jordan"]),
    );
  });

  test("encodes setTextRecord for the target name service", () => {
    const call = encodeSetTextRecordCall(
      to,
      "jordan",
      "avatar",
      "https://example.com/a.png",
    );

    expect(call.to).toBe(to);
    expect(call.data).toBe(
      NAME_SERVICE_INTERFACE.encodeFunctionData("setTextRecord", [
        "jordan",
        "avatar",
        "https://example.com/a.png",
      ]),
    );
  });
});
