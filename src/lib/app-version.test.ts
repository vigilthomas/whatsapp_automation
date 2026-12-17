import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/version/route";
import { APP_BUILD_ID, isOtherBuild } from "./app-version";

describe("isOtherBuild", () => {
  it("is true only for a readable, different build id", () => {
    expect(isOtherBuild({ version: "b2" }, "b1")).toBe(true);
    expect(isOtherBuild({ version: "b1" }, "b1")).toBe(false);
    for (const junk of [null, undefined, "b2", {}, { version: "" }, { version: 2 }]) expect(isOtherBuild(junk, "b1")).toBe(false);
  });

  it("matches what the same build's API answers", async () => {
    const answer = await GET().json();
    expect(answer).toEqual({ version: APP_BUILD_ID });
    expect(isOtherBuild(answer)).toBe(false);
  });
});
