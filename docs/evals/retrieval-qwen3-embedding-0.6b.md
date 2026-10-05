# Retrieval eval — qwen3-embedding-0.6b (golden set v2)

66 documents (16 answer documents + 50 look-alike distractors), 36 queries (16 exact-wording, 20 paraphrase). Embedder: qwen3-embedding-0.6b.

| Retriever | Queries | Document recall@3 | Document recall@10 | Document MRR | Passage recall@10 |
|---|---|---|---|---|---|
| Lexical | exact (16) | 94 % | 94 % | 0.94 | 94 % |
| Lexical | paraphrase (20) | 5 % | 5 % | 0.03 | 0 % |
| Lexical | all (36) | 44 % | 44 % | 0.43 | 42 % |
| Semantic | exact (16) | 100 % | 100 % | 1.00 | 100 % |
| Semantic | paraphrase (20) | 100 % | 100 % | 0.97 | 75 % |
| Semantic | all (36) | 100 % | 100 % | 0.99 | 86 % |
| Hybrid (RRF) | exact (16) | 100 % | 100 % | 1.00 | 100 % |
| Hybrid (RRF) | paraphrase (20) | 100 % | 100 % | 0.97 | 100 % |
| Hybrid (RRF) | all (36) | 100 % | 100 % | 0.99 | 100 % |

Server time per query (median / p95, includes the query embedding unless cached): lexical 8 / 18 ms, semantic 265 / 470 ms, hybrid 16 / 26 ms.

## Misses (hybrid, document not in top 10 or not first)

- (paraphrase) "can I move out before the year is up" → expected lease; rank 2; top: broadband, lease, meeting

## Distance calibration (SEMANTIC_MAX_DISTANCE)

| Set | n | min | p50 | p90 | max |
|---|---|---|---|---|---|
| Correct document (golden queries) | 36 | 0.270 | 0.440 | 0.541 | 0.581 |
| Nearest match, unanswerable queries | 12 | 0.495 | 0.678 | 0.753 | 0.775 |

Nearest match per unanswerable query:

- "jollof rice recipe for twelve people" → x-manual-22 at 0.665
- "boarding pass for my flight to Tokyo" → passport at 0.585
- "football match results last weekend" → medical at 0.711
- "how to repot a cactus" → x-letter-5 at 0.775
- "guitar chords for a wedding song" → invoice at 0.753
- "my daughter’s piano exam certificate" → payslip at 0.699
- "tax return for self-employed freelancers" → payslip at 0.587
- "wedding guest list and seating plan" → medical at 0.678
- "bicycle tyre pressure chart" → invoice at 0.696
- "dentist appointment reminder" → medical at 0.540
- "mortgage offer from the building society" → x-lease-24 at 0.551
- "birth certificate replacement application" → passport at 0.495

R-17 gate (hybrid document and passage recall@10 ≥ 95 %): **PASS** — document 100 %, passage 100 %.
