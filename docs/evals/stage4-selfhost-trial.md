# Stage 4 trial: a self-hosted open model for summaries (2026-10-05)

**Question:** can an open model, self-hosted on the backend, write DocVault's document cards (title, summary, key points, tags, category suggestion) well enough, and fast enough, to avoid a paid AI provider for this part of the pipeline?

**Setup:**
- Model: [Qwen3-4B](https://huggingface.co/Qwen/Qwen3-4B-GGUF), Apache-2.0, Q4_K_M quantisation (2.5 GB, SHA-256 verified).
- Server: llama.cpp in Docker, **CPU only**. The host is an Intel Mac with Docker limited to 12 vCPU and 7.75 GB.
- Request: the production summarise prompt, JSON Schema and corrective retry, through `OpenAICompatibleChatModel`. "Thinking" was switched off.
- Corpus: 8 synthetic documents (lease, payslip, home insurance, employment contract, invoice, phone manual, clinic letter, meeting minutes), each with key facts a good card should mention and the expected category.
- To reproduce:

  ```bash
  docker compose -f infra/docker-compose.yml --profile llm up -d llm
  ```

  then run `node dist/ai/eval/summary-trial.cli.js` (see the file header for the arguments).

## Results

| Run | Valid JSON (1st try) | Key facts on card | Category right | Bad passage refs | Latency median / max | Output speed |
|---|---|---|---|---|---|---|
| Fake model (baseline) | 100 % | 75 % ¹ | — | 0 | 0 s | — |
| Qwen3-4B, original prompt | 100 % | 75 % | 88 % | 0 | 54 s / 84 s | 4.4 tok/s |
| Qwen3-4B, prompt 2 | 100 % | 77 % ² | 88 % | 0 | 49 s / 65 s | 5.1 tok/s |
| **Qwen3-4B, final prompt** | **100 %** | **85 %** | **75 %** | **0** | **40 s / 47 s** | **6.2 tok/s** |

¹ The fake copies sentences verbatim, so it "contains" facts while reading poorly; its cards are not comparable on quality.
² Understated: the scorer missed US-style dates ("November 14, 2026").

Full cards for every run are in the per-run reports in this folder: `summary-trial-<run>.md` and `.json`.

## What the cards are like (read, not just scored)
- **Good:**
  - always valid, schema-conforming JSON;
  - no invented passage references;
  - summaries are real one-line abstractions with the specifics a person wants (who, dates, amounts);
  - after the prompt change, key points are phrased rather than copied, and come from the whole document rather than only its start.
- **Factual slips:** about one per 8-document run, a different one each time.
  - "monthly salary of £58,500" for an annual salary (prompt 2);
  - "annual excess" for a per-claim excess (final; probably prompted by my own "annual vs monthly" wording).
- **Category rules not followed reliably:** the payslip was filed under *Work* in every run, despite an explicit "payslips are finance" rule. Suggestions are only suggestions — the user confirms every one (CAT-7) — so this is tolerable, not ideal.
- **Positional habits:** key points cluster on passages 0–3. On longer real documents this risks missing late, decisive facts. The lease's two-month notice period was missed in 2 of 3 runs.
- **Prompt sensitivity:** each prompt change fixed some cards and broke others. Eight documents are too few to tune on; a proper evaluation set (Stage 5) should drive further prompt changes.

## Speed and cost
- **Per document:** about 40–55 s on this CPU. That fits the design's "processing takes about a minute per file" for background summaries.
- **Batch import:** about 1 document a minute serially. llama.cpp serves 4 requests at once, which raises throughput, not per-document latency. A 100-document import would take on the order of an hour on hardware like this. A modern server CPU is faster; a GPU is faster still.
- **Cost:** no per-token cost. Documents never leave your servers, so no AI provider data agreement is needed (OQ-8).
- **Not suitable for Ask** (Stage 6) at this speed. A 200-token streamed answer at ~6 tokens/s takes 30 s or more, far outside the first-token and answer budgets, and grounded answers with exact citations are where small models are weakest.

## Recommendation
1. **Summaries can be self-hosted.** Qwen3-4B (or similar) behind `AI_PROVIDER=openai-compatible` is good enough for background card-writing if the user can edit cards and confirms categories, both of which the app already supports. Keep the final prompt; it helps any model.
2. **Before relying on it:** try the larger Qwen2.5-7B-Instruct (Apache-2.0) to see whether the factual slips drop. Expect roughly half the speed on CPU. Plan a GPU host if import throughput matters.
3. **Decide Ask separately, at Stage 6.** Options: a GPU-hosted larger open model, or Anthropic. This trial says a CPU-hosted 4B model can't meet the answer requirements.
4. **Embeddings (Stage 5) can be self-hosted too.** A CPU embedding model is practical and keeps search fully in-house.
