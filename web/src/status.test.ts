import { describe, expect, it } from "vitest";

import { modeStatusClass, modeStatusText } from "./status";

describe("header status pill", () => {
  it("follows the live health mode", () => {
    expect(modeStatusText("live")).toBe("Live · Košice knowledge base");
    expect(modeStatusClass("ok")).toBe("status-pill status-pill--ok");
  });

  it("follows the mock health mode", () => {
    expect(modeStatusText("mock")).toBe("Mock mode");
    expect(modeStatusClass("error")).toBe("status-pill status-pill--error");
  });
});
