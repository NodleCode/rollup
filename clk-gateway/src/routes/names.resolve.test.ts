import request from "supertest";

const resolve = jest.fn();
const resolveName = jest.fn();

jest.mock("../sendNameServiceWrite", () => ({
  sendPaymasterNameServiceWrite: jest.fn(),
}));

jest.mock("../setup", () => ({
  clickNSDomain: "clk",
  nodleNSDomain: "nodl",
  parentTLD: "eth",
  clickNameServiceContract: { resolve },
  nodleNameServiceContract: { resolve },
  nameServiceContracts: { clk: { resolve }, nodl: { resolve } },
  l1Provider: { resolveName },
}));

import express from "express";
import { NAME_SERVICE_INTERFACE } from "../interfaces";
import { HttpError } from "../types";
import namesRouter from "./names";

const OWNER = "0x0000000000000000000000000000000000000001";

const app = express();
app.use(express.json());
app.use("/name", namesRouter);
app.use((err: any, req: any, res: any, next: any) => {
  res
    .status(err instanceof HttpError ? err.statusCode : 500)
    .json({ error: err.message });
});

const resolveRequest = (name: string) =>
  request(app).post("/name/resolve").send({ name });

// An error that escapes this handler ends the gateway process, so every
// failure has to reach the client as a response.
describe("POST /name/resolve", () => {
  beforeEach(() => {
    resolve.mockReset();
    resolveName.mockReset();
  });

  test("returns the owner", async () => {
    resolve.mockResolvedValue(OWNER);
    const response = await resolveRequest("jordan.nodl.eth").expect(200);
    expect(response.body).toEqual({ owner: OWNER });
  });

  test("returns 400 for an invalid or missing name", async () => {
    await resolveRequest("jordan.eth").expect(400);
    await request(app).post("/name/resolve").send({}).expect(400);
  });

  test("returns 404 for an unregistered name and 410 for an expired one", async () => {
    resolve.mockRejectedValue({
      data: NAME_SERVICE_INTERFACE.encodeErrorResult("ERC721NonexistentToken", [
        1n,
      ]),
    });
    await resolveRequest("jordan.nodl.eth").expect(404);

    resolve.mockRejectedValue({
      data: NAME_SERVICE_INTERFACE.encodeErrorResult("NameExpired", [
        OWNER,
        1n,
      ]),
    });
    await resolveRequest("jordan.clk.eth").expect(410);
  });

  test("returns 500 when an RPC call fails", async () => {
    resolve.mockRejectedValue(new Error("timeout"));
    await resolveRequest("jordan.nodl.eth").expect(500);

    resolveName.mockRejectedValue(new Error("timeout"));
    await resolveRequest("jordan.example.eth").expect(500);
  });
});
