import request from "supertest";
import { describe, expect, it } from "vitest";
import type { AgentRun, AskAgent } from "../../src/agent/graph.js";
import { LlmUnavailableError } from "../../src/agent/llm.js";
import { REFUSAL } from "../../src/domain/constants.js";
import { makeTestApp } from "../helpers.js";

const answered: AgentRun = {
  status: "answered",
  answer: "Employees get 24 days of paid annual leave per calendar year.",
  citations: [
    {
      doc_id: "hr-leave-policy",
      title: "Leave Policy",
      section: "Annual Leave",
      section_id: "annual-leave",
      version: "2.0",
    },
  ],
  rewrites: 0,
  rerankFallback: false,
  docIds: ["hr-leave-policy"],
  trace: [],
};
const refused: AgentRun = {
  status: "refused",
  answer: REFUSAL,
  citations: [],
  rewrites: 1,
  rerankFallback: false,
  docIds: [],
  trace: [],
};

const agentReturning = (r: AgentRun | (() => never)): AskAgent => ({
  run: async () => (typeof r === "function" ? r() : r),
});

describe("POST /ask", () => {
  it("API1/A5: no key gives 401 with a WWW-Authenticate header", async () => {
    const t = await makeTestApp({ agent: agentReturning(answered) });
    const res = await request(t.app).post("/ask").send({ question: "hi" });
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: "unauthorized" });
    expect(res.headers["www-authenticate"]).toBe("ApiKey");
  });

  it("API2/A6: invalid, revoked and bearer-revoked keys are identical to a missing key", async () => {
    const t = await makeTestApp({ agent: agentReturning(answered) });
    const base = await request(t.app).post("/ask").send({ question: "hi" });
    const bad = await request(t.app)
      .post("/ask")
      .set("x-api-key", "ska_" + "A".repeat(43))
      .send({ question: "hi" });
    const garbage = await request(t.app)
      .post("/ask")
      .set("x-api-key", "garbage")
      .send({ question: "hi" });
    const revoked = await request(t.app)
      .post("/ask")
      .set("x-api-key", t.keys.revoked)
      .send({ question: "hi" });
    const bearer = await request(t.app)
      .post("/ask")
      .set("Authorization", `Bearer ${t.keys.revoked}`)
      .send({ question: "hi" });
    for (const r of [bad, garbage, revoked, bearer]) {
      expect(r.status).toBe(401);
      expect(r.body).toEqual(base.body);
      expect(r.headers["www-authenticate"]).toBe(base.headers["www-authenticate"]);
    }
  });

  it("API3: a missing question is a 400 naming only the path", async () => {
    const t = await makeTestApp({ agent: agentReturning(answered) });
    const res = await request(t.app).post("/ask").set("x-api-key", t.keys.hr).send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("bad_request");
    expect(res.body.details[0].path).toBe("question");
  });

  it("API4: a body with a team field is rejected", async () => {
    const t = await makeTestApp({ agent: agentReturning(answered) });
    const res = await request(t.app)
      .post("/ask")
      .set("x-api-key", t.keys.general)
      .send({ question: "x", team: "hr" });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("hr");
  });

  it("API5: an over-long question is a 400", async () => {
    const t = await makeTestApp({ agent: agentReturning(answered) });
    const res = await request(t.app)
      .post("/ask")
      .set("x-api-key", t.keys.hr)
      .send({ question: "x".repeat(1001) });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("xxxx");
  });

  it("API6: an answer has the documented shape and a matching request id", async () => {
    const t = await makeTestApp({ agent: agentReturning(answered) });
    const res = await request(t.app)
      .post("/ask")
      .set("x-api-key", t.keys.hr)
      .send({ question: "How many days?" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      status: "answered",
      answer: answered.answer,
      citations: answered.citations,
    });
    expect(res.headers["x-request-id"]).toBe(res.body.request_id);
  });

  it("API7: a refusal is the constant text with no citations", async () => {
    const t = await makeTestApp({ agent: agentReturning(refused) });
    const res = await request(t.app)
      .post("/ask")
      .set("x-api-key", t.keys.finance)
      .send({ question: "salary band C?" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "refused", answer: REFUSAL, citations: [] });
  });

  it("API8: refusals for different reasons are byte-identical apart from request_id", async () => {
    const t = await makeTestApp({
      agent: agentReturning({ ...refused, rewrites: 0, trace: [{ node: "route", ms: 1 }] }),
    });
    const t2 = await makeTestApp({ agent: agentReturning(refused) });
    const a = await request(t.app)
      .post("/ask")
      .set("x-api-key", t.keys.hr)
      .send({ question: "hello" });
    const b = await request(t2.app)
      .post("/ask")
      .set("x-api-key", t2.keys.hr)
      .send({ question: "obscure" });
    const strip = (o: Record<string, unknown>) => ({ ...o, request_id: undefined });
    expect(strip(a.body)).toEqual(strip(b.body));
  });

  it("API9: an unavailable LLM gives 503 and an audit error_code", async () => {
    const t = await makeTestApp({
      agent: {
        run: async () => {
          throw new LlmUnavailableError("llm_rate_limited");
        },
      },
    });
    const res = await request(t.app)
      .post("/ask")
      .set("x-api-key", t.keys.hr)
      .send({ question: "q" });
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: "service_unavailable" });
    expect(t.sink.entries.at(-1)).toMatchObject({
      outcome: "error",
      error_code: "llm_rate_limited",
    });
  });

  it("an unexpected error gives a bare 500", async () => {
    const t = await makeTestApp({
      agent: {
        run: async () => {
          throw new Error("secret internals");
        },
      },
    });
    const res = await request(t.app)
      .post("/ask")
      .set("x-api-key", t.keys.hr)
      .send({ question: "q" });
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: "internal_error" });
  });

  it("API10: /health needs no key and lists no document titles", async () => {
    const t = await makeTestApp();
    const res = await request(t.app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.llm_model).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toMatch(/Salary|Handbook|Leave Policy/);
  });

  it("API11: exactly one audit line per request, and no raw key anywhere", async () => {
    const t = await makeTestApp({ agent: agentReturning(answered) });
    await request(t.app).post("/ask").send({ question: "q" });
    await request(t.app).post("/ask").set("x-api-key", t.keys.revoked).send({ question: "q" });
    await request(t.app).post("/ask").set("x-api-key", t.keys.hr).send({});
    await request(t.app)
      .post("/ask")
      .set("x-api-key", t.keys.hr)
      .send({ question: "How many days?" });
    expect(t.sink.entries.map((e) => e.outcome)).toEqual([
      "unauthorized",
      "unauthorized",
      "bad_request",
      "answered",
    ]);
    const log = t.sink.lines.join("\n");
    for (const k of Object.values(t.keys)) expect(log).not.toContain(k);
    expect(t.sink.entries[3]).toMatchObject({
      key_id: "hr_key",
      team: "hr",
      tool: "ask",
      channel: "api",
      doc_ids: ["hr-leave-policy"],
    });
    expect(t.sink.entries[0]).toMatchObject({ key_id: null, team: null, query: null });
  });

  it("API12: unknown routes give 404, and bad JSON gives 400", async () => {
    const t = await makeTestApp();
    const nf = await request(t.app).get("/admin");
    expect(nf.status).toBe(404);
    expect(nf.body).toEqual({ error: "not_found" });
    const bad = await request(t.app)
      .post("/ask")
      .set("content-type", "application/json")
      .send("{oops");
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: "bad_request" });
  });

  it("accepts Bearer auth and does not advertise Express", async () => {
    const t = await makeTestApp({ agent: agentReturning(answered) });
    const res = await request(t.app)
      .post("/ask")
      .set("Authorization", `Bearer ${t.keys.general}`)
      .send({ question: "q" });
    expect(res.status).toBe(200);
    expect(res.headers["x-powered-by"]).toBeUndefined();
  });
});
