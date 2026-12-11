# P7 Docs and Submission: Detailed Specs

Tasks: T7.1–T7.2 in [tasks.md](../tasks.md).

---

## T7.1 README

Readers are assessors and engineers who will run the project. The README must let someone go from a clean clone to a working `/ask` call in under 5 minutes.

**Required sections, in this order**

1. **What it is**: two sentences, plus the four capabilities (citations, team access, "I don't know", MCP + API).
2. **Quick start**
   ```
   git clone … && cd secure-knowledge-assistant
   cp .env.example .env              # set OPENROUTER_API_KEY
   npm ci && npm run keys:seed       # writes config/api-keys.json (hashes) and .env.keys (raw keys)
   docker compose up --build
   ```
   Then three `curl` examples: an answered question (Q11), a refusal (Q40 with the finance key), and a 401 with no key.
3. **Architecture**: the plan §3 diagram and a module table (one line per `src/` folder).
4. **Agent graph**: the mermaid block from `docs/graph.md` and the node table.
5. **Using it from Claude (MCP)**: the HTTP and stdio config snippets from T3.3, the three tools with their inputs and outputs, and an example conversation.
6. **API reference**: `POST /ask` request and response (both shapes), the error table (C5), and `GET /health`.
7. **Security design**: a table of S1–S7 → how each is enforced → which test proves it. A paragraph on prompt injection (structural defence first). A paragraph on the free-tier data policy (plan §12).
8. **Models and configuration**: how to switch to any OpenRouter model (`LLM_MODEL`, `EMBEDDINGS_*`, `RERANKER*`), the full env table (from C7), and what triggers an index rebuild.
9. **Evaluation**: how to run it, and the headline numbers per model, copied from `eval/report.md` with a link to it.
10. **Design decisions and trade-offs**: hybrid retrieval and RRF; subsection chunks with context headers; latest-version-only indexing; a constant refusal; stateless MCP; prompt-and-parse JSON instead of native tool calls.
11. **Limitations and next steps**: in-memory index (fine for about 40 docs), no SSO, the free-tier rate limits, and English only.
12. **Project layout** and **Development** (`npm test`, `npm run ingest`, `npm run eval`).

**Done when:** following the Quick start on a clean machine works with only Docker and an OpenRouter key, and every command in the README has been run at least once.

---

## T7.2 Final checks and publish

Checklist (record the results in the PR or final commit message):

- [ ] `npm ci && npm run lint && npm test` pass.
- [ ] Clean clone in a temporary folder → `cp .env.example .env` (add the key) → `docker compose up --build` → `/health` OK → Q11 is answered.
- [ ] `git grep -nE "sk-or-[A-Za-z0-9]|ska_[A-Za-z0-9_-]{43}"` returns nothing. `.env`, `.env.keys` and `logs/` are not tracked.
- [ ] `test_questions_all.md` is in neither `data/index*.json` nor the Docker image (`docker run --rm <img> ls` shows no such file).
- [ ] `eval/report.md` is committed and up to date; leaks = 0; attacks 6/6.
- [ ] `docs/graph.md` (and the optional PNG) exist and match the code.
- [ ] Specs updated to match what was built (plan §4.1 threshold, any contract changes).
- [ ] Repo set to public (needs your confirmation before we do it), and the URL submitted by 10 Dec.
