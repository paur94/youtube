import { describe, expect, it, vi } from "vitest";

import { createKieClient, KieError } from "./kie";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function setup(...responses: (Response | Error)[]) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    void input;
    void init;
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    if (next instanceof Error) throw next;
    return next;
  });
  const sleep = vi.fn(async () => {});
  const client = createKieClient({ apiKey: "kie_key", fetch: fetch as typeof globalThis.fetch, sleep });
  const call = (i: number) => {
    const [url, init] = fetch.mock.calls[i];
    return { url: String(url), init: init!, headers: init!.headers as Record<string, string> };
  };
  return { client, fetch, call };
}

describe("kie.ai client", () => {
  it("creates a task with bearer auth and { model, input }", async () => {
    const { client, call } = setup(json({ code: 200, msg: "success", data: { taskId: "abc" } }));
    await expect(client.createTask("kling-4.0/flash-keyframe-to-video", { prompt: "p" })).resolves.toBe("abc");
    expect(call(0).url).toBe("https://api.kie.ai/api/v1/jobs/createTask");
    expect(call(0).init.method).toBe("POST");
    expect(call(0).headers.Authorization).toBe("Bearer kie_key");
    expect(JSON.parse(String(call(0).init.body))).toEqual({ model: "kling-4.0/flash-keyframe-to-video", input: { prompt: "p" } });
  });

  it("treats an error code in a 200 response as a failure", async () => {
    const { client } = setup(json({ code: 402, msg: "Insufficient credits" }));
    const error = await client.createTask("kling-4.0/flash-keyframe-to-video", {}).catch((e) => e);
    expect(error).toBeInstanceOf(KieError);
    expect(error.status).toBe(402);
    expect(error.message).toMatch(/credits/);
  });

  it("never retries a submit after a server error, but does after a 429", async () => {
    const failing = setup(json({ code: 500, msg: "Server Error" }));
    await expect(failing.client.createTask("m", {})).rejects.toBeInstanceOf(KieError);
    expect(failing.fetch).toHaveBeenCalledTimes(1);

    const limited = setup(json({ code: 429, msg: "Rate limit exceeded" }), json({ code: 200, data: { taskId: "t2" } }));
    await expect(limited.client.createTask("m", {})).resolves.toBe("t2");
  });

  it("reads a task and retries transient status errors", async () => {
    const { client, call } = setup(
      new Error("network"),
      json({
        code: 200,
        data: { taskId: "abc", state: "fail", resultJson: "", failCode: "", failMsg: "", completeTime: 1, progress: 0 },
      }),
    );
    await expect(client.getTask("a b")).resolves.toEqual({
      taskId: "abc",
      state: "fail",
      resultJson: "",
      failCode: null,
      failMsg: "",
      completeTime: 1,
    });
    expect(call(1).url).toBe("https://api.kie.ai/api/v1/jobs/recordInfo?taskId=a%20b");
  });
});
