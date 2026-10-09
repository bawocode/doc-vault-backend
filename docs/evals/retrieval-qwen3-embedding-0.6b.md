# Retrieval eval — qwen3-embedding-0.6b (golden set v2)

66 documents (16 answer documents + 50 look-alike distractors), 36 queries (16 exact-wording, 20 paraphrase). Embedder: qwen3-embedding-0.6b.

| Retriever | Queries | Document recall@3 | Document recall@10 | Document MRR | Passage recall@10 |
|---|---|---|---|---|---|
| Lexical | exact (16) | 94 % | 94 % | 0.94 | 94 % |
| Lexical | paraphrase (20) | 5 % | 5 % | 0.03 | 0 % |
| Lexical | all (36) | 44 % | 44 % | 0.43 | 42 % |
| Semantic | exact (16) | 100 % | 100 % | 1.00 | 100 % |
| Semantic | paraphrase (20) | 95 % | 100 % | 0.96 | 80 % |
| Semantic | all (36) | 97 % | 100 % | 0.98 | 89 % |
| Hybrid (RRF) | exact (16) | 100 % | 100 % | 1.00 | 100 % |
| Hybrid (RRF) | paraphrase (20) | 95 % | 100 % | 0.96 | 100 % |
| Hybrid (RRF) | all (36) | 97 % | 100 % | 0.98 | 100 % |

Server time per query (median / p95, includes the query embedding unless cached): lexical 11 / 18 ms, semantic 91 / 130 ms, hybrid 17 / 20 ms.

## Misses (hybrid, document not in top 10 or not first)

- (paraphrase) "can I move out before the year is up" → expected lease; rank 10; top: broadband, x-letter-11, x-letter-47

## Distance calibration (SEMANTIC_MAX_DISTANCE)

| Set | n | min | p50 | p90 | max |
|---|---|---|---|---|---|
| Correct document (golden queries) | 36 | 0.327 | 0.470 | 0.537 | 0.599 |
| Nearest match, unanswerable queries | 12 | 0.484 | 0.583 | 0.662 | 0.684 |

Nearest match per unanswerable query:

- "jollof rice recipe for twelve people" → x-manual-22 at 0.583
- "boarding pass for my flight to Tokyo" → x-policy-2 at 0.522
- "football match results last weekend" → medical at 0.649
- "how to repot a cactus" → x-manual-4 at 0.684
- "guitar chords for a wedding song" → x-invoice-25 at 0.662
- "my daughter’s piano exam certificate" → medical at 0.642
- "tax return for self-employed freelancers" → payslip at 0.527
- "wedding guest list and seating plan" → medical at 0.571
- "bicycle tyre pressure chart" → medical at 0.627
- "dentist appointment reminder" → medical at 0.484
- "mortgage offer from the building society" → x-letter-11 at 0.508
- "birth certificate replacement application" → passport at 0.521

R-17 gate (hybrid document and passage recall@10 ≥ 95 %): **PASS** — document 100 %, passage 100 %.

## Re-ranking and follow-up rewriting (bge-reranker-v2-m3; rewrite model qwen3-4b)

Passages handed to the answer model: top 10. "Passage@3" = the golden passage is in the top 3.

| Set | Arm | Passage@1 | Passage@3 | Passage@10 | Passage MRR | Document@3 | Retrieval ms p50 / p95 |
|---|---|---|---|---|---|---|---|
| golden (36) | hybrid | 86 % | 94 % | 100 % | 0.91 | 97 % | 15 / 21 |
| golden (36) | hybrid + re-rank | 89 % | 97 % | 97 % | 0.93 | 100 % | 4395 / 5318 |
| follow-ups (15) | raw | 53 % | 60 % | 73 % | 0.58 | 60 % | 116 / 264 |
| follow-ups (15) | heuristic | 67 % | 93 % | 93 % | 0.79 | 100 % | 130 / 253 |
| follow-ups (15) | heuristic + re-rank | 67 % | 100 % | 100 % | 0.83 | 100 % | 5531 / 6352 |
| follow-ups (15) | model | 53 % | 87 % | 87 % | 0.70 | 93 % | 164 / 324 |
| follow-ups (15) | model + re-rank | 67 % | 100 % | 100 % | 0.83 | 100 % | 6027 / 7119 |

### Rewrites

- "How much is the rent on my flat?" → "and when does it end?": heuristic "and when does it end? rent flat"; model "and when does it end? (it is the rent on my flat)"
- "How much is the rent on my flat?" → "can I leave before then?": heuristic "can I leave before then? rent flat"; model "Can I leave before the move-in date?"
- "When does my home insurance renew?" → "how long do I have to tell them about damage?": heuristic "how long do I have to tell them about damage? home insurance renew"; model "how long do I have to tell them about damage for my home insurance?"
- "What is my salary at Meridian?" → "how much notice do I have to give?": heuristic "how much notice do I have to give?"; model "how much notice do I have to give at Meridian?"
- "How much is my gym membership?" → "how do I cancel it?": heuristic "how do I cancel it? gym membership"; model "how do I cancel my gym membership?"
- "How much is my gym membership?" → "can I pause it?": heuristic "can I pause it? gym membership"; model "Can I pause my gym membership?"
- "How fast is my fibre broadband?" → "will the price go up?": heuristic "will the price go up? fast fibre broadband"; model "will the price of my fibre broadband go up?"
- "How fast is my fibre broadband?" → "what if I leave early?": heuristic "what if I leave early? fast fibre broadband"; model "What is the impact of leaving early on the overall project timeline?"
- "What did the clinic say about my blood test?" → "when do I go back?": heuristic "when do I go back? clinic say blood test"; model "When do I go back for another blood test?"
- "When was Biscuit vaccinated?" → "when is the next one due?": heuristic "when is the next one due? biscuit vaccinated"; model "When is the next vaccination due for Biscuit?"
- "When was my boiler last serviced?" → "and the next one?": heuristic "and the next one? boiler last serviced"; model "When was the boiler in the main house last serviced?"
- "What does my washing machine guarantee cover?" → "how do I claim on it?": heuristic "how do I claim on it? washing machine guarantee cover"; model "how do I claim on the washing machine guarantee?"
- "How much is my car finance payment?" → "can I pay it off early?": heuristic "can I pay it off early? car finance payment"; model "Can I pay it off early for my car finance?"
- "How much do I owe Rowan Supplies?" → "when is it due?": heuristic "when is it due? owe rowan supplies"; model "when is the payment due to Rowan Supplies?"
- "When does the autumn term start?" → "and half term?": heuristic "and half term? autumn start"; model "and half term?"
