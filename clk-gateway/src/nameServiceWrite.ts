import { NAME_SERVICE_INTERFACE } from "./interfaces";

export type NameServiceCall = {
  to: string;
  data: string;
};

export function encodeRegisterCall(
  to: string,
  owner: string,
  name: string,
): NameServiceCall {
  return {
    to,
    data: NAME_SERVICE_INTERFACE.encodeFunctionData("register", [owner, name]),
  };
}

export function encodeSetTextRecordCall(
  to: string,
  name: string,
  key: string,
  value: string,
): NameServiceCall {
  return {
    to,
    data: NAME_SERVICE_INTERFACE.encodeFunctionData("setTextRecord", [
      name,
      key,
      value,
    ]),
  };
}
