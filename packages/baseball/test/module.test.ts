import { describe, expect, it } from "vitest";
import { checkSportModule } from "@dp/core";
import { baseballModule } from "../src";

describe("baseball as a sport module", () => {
  it("passes the same conformance check every future sport must pass", () => {
    expect(checkSportModule(baseballModule)).toEqual([]);
  });
});
