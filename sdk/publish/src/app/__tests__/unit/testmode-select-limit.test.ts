import { describe, expect, it } from "vitest";

import { decodeDefinitionSelect, decodeRowsRequest } from "../../testmode/rows/request";

const repeated = (item: string, count: number) => Array<string>(count).fill(item).join(",");
const refusal = "incorrect-input: the select has more than 21632 items";

describe("the item limit of a select", () => {
  const largest = `${repeated("id", 1652)},${repeated(`deals(${repeated("id", 1664)})`, 12)}`;

  it("reads the largest select a request can use", () => {
    const body = JSON.stringify({ table: "contacts", select: largest });
    expect(decodeRowsRequest("select", body).read?.select).toHaveLength(1664);
  });

  const past = `${largest},id`;
  const pastDefinition = repeated("id", 21633);

  it.each([
    ["a table read", () => decodeRowsRequest("select", JSON.stringify({ table: "contacts", select: past }))],
    [
      "returning",
      () => decodeRowsRequest("insert", JSON.stringify({ table: "contacts", rows: [{}], select: past })),
    ],
    ["a definition read", () => decodeDefinitionSelect(JSON.stringify({ select: pastDefinition }))],
    [
      "the columns of a link",
      () => decodeDefinitionSelect(JSON.stringify({ select: `company(${repeated("id", 21632)})` })),
    ],
    [
      "a definition read by key",
      () => decodeDefinitionSelect(JSON.stringify({ select: pastDefinition, keys: ["1"] })),
    ],
  ])("refuses one item more in %s", (_name, decode) => {
    expect(decode).toThrow(refusal);
  });
});
