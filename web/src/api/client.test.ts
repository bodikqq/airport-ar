import { afterEach, describe, expect, it, vi } from "vitest";

import sourceWhitelistFixture from "../../../shared/fixtures/v1.1/source-whitelist.json";
import { getHealth, getSourceWhitelist } from "./client";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("API client error classification", () => {
  it.each([502, 503, 504])(
    "treats a non-JSON HTTP %i gateway response as a network error",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response("Bad gateway", { status })),
      );

      await expect(getHealth()).rejects.toMatchObject({ kind: "network" });
    },
  );

  it("keeps a structured gateway error as an API error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json(
          {
            contractVersion: "1.0.0",
            error: {
              code: "INTERNAL_ERROR",
              message: "Upstream service failed.",
              requestId: "request-1234",
            },
          },
          { status: 503 },
        ),
      ),
    );

    await expect(getHealth()).rejects.toMatchObject({
      kind: "http",
      code: "INTERNAL_ERROR",
    });
  });

  it.each([200, 500])(
    "keeps a malformed HTTP %i response as a validation error",
    async (status) => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response("Not JSON", { status })),
      );

      await expect(getHealth()).rejects.toMatchObject({ kind: "validation" });
    },
  );

  it("requests and validates the source whitelist endpoint", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json(sourceWhitelistFixture));
    vi.stubGlobal("fetch", fetchMock);

    const whitelist = await getSourceWhitelist();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/sources/whitelist",
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(whitelist.counts.approved).toBe(2);
    expect(whitelist.sources[0].id).toBe("airport-home");
  });

  it("turns a stalled request into a network error", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_input: string | URL | Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("The operation was aborted.", "AbortError"));
            });
          }),
      ),
    );

    const request = getHealth();
    const rejection = expect(request).rejects.toMatchObject({ kind: "network" });
    await vi.advanceTimersByTimeAsync(10_000);
    await rejection;
  });
});
