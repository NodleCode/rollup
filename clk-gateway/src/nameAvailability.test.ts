const expires = jest.fn();

jest.mock("./setup", () => ({
  nameServiceContracts: {
    nodl: { expires },
    clk: { expires },
  },
}));

import { id } from "ethers";
import {
  assertNameAvailable,
  isNameAlreadyExistsError,
} from "./nameAvailability";

describe("name availability", () => {
  beforeEach(() => {
    expires.mockReset();
  });

  test("rejects an unexpired name", async () => {
    expires.mockResolvedValue(BigInt(Math.floor(Date.now() / 1000) + 3600));

    await expect(assertNameAvailable("jordan", "nodl")).rejects.toMatchObject({
      message: "Name already registered",
      statusCode: 409,
    });
  });

  test("allows a missing or expired name", async () => {
    expires.mockResolvedValue(0n);
    await expect(
      assertNameAvailable("available", "nodl"),
    ).resolves.toBeUndefined();

    expires.mockResolvedValue(1n);
    await expect(
      assertNameAvailable("oldname", "nodl"),
    ).resolves.toBeUndefined();
  });

  test("recognizes the NameAlreadyExists revert", () => {
    const selector = id("NameAlreadyExists(address,uint256)").slice(0, 10);
    expect(selector).toBe("0x4709f27a");
    expect(
      isNameAlreadyExistsError({
        data:
          "0x4709f27a000000000000000000000000e341638f91f7b6a09fb76c8adce34c43ec32d594" +
          "000000000000000000000000000000000000000000000000000000006bfcd47b",
      }),
    ).toBe(true);
    expect(isNameAlreadyExistsError({ message: "execution reverted" })).toBe(
      false,
    );
  });
});
