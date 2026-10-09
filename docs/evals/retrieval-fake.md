# Retrieval eval — fake (golden set v2)

66 documents (16 answer documents + 50 look-alike distractors), 36 queries (16 exact-wording, 20 paraphrase). Embedder: fake-embedder-1.

| Retriever | Queries | Document recall@3 | Document recall@10 | Document MRR | Passage recall@10 |
|---|---|---|---|---|---|
| Lexical | exact (16) | 94 % | 94 % | 0.94 | 94 % |
| Lexical | paraphrase (20) | 5 % | 5 % | 0.03 | 0 % |
| Lexical | all (36) | 44 % | 44 % | 0.43 | 42 % |
| Semantic | exact (16) | 100 % | 100 % | 1.00 | 94 % |
| Semantic | paraphrase (20) | 35 % | 50 % | 0.33 | 40 % |
| Semantic | all (36) | 64 % | 72 % | 0.63 | 64 % |
| Hybrid (RRF) | exact (16) | 100 % | 100 % | 1.00 | 100 % |
| Hybrid (RRF) | paraphrase (20) | 35 % | 50 % | 0.33 | 40 % |
| Hybrid (RRF) | all (36) | 64 % | 72 % | 0.63 | 67 % |

Server time per query (median / p95, includes the query embedding unless cached): lexical 8 / 12 ms, semantic 9 / 13 ms, hybrid 13 / 18 ms.

## Misses (hybrid, document not in top 10 or not first)

- (paraphrase) "can I move out before the year is up" → expected lease; not found; top: x-lease-48, x-lease-18, x-lease-0
- (paraphrase) "what did I take home after tax" → expected payslip; not found; top: insurance, x-letter-35, x-letter-23
- (paraphrase) "how long before I can quit my job without short notice" → expected contract; rank 6; top: manual, gym, boiler
- (paraphrase) "what am I paid per year at my new job" → expected contract; not found; top: car-loan, payslip, x-letter-47
- (paraphrase) "what happens if I pay the supplier late" → expected invoice; not found; top: x-lease-18, x-lease-24, x-lease-36
- (paraphrase) "diabetes medication tablets dose" → expected medical; not found; top: passport, vet, insurance
- (paraphrase) "when is the project going live" → expected meeting; rank 10; top: x-lease-30, x-lease-12, x-lease-36
- (paraphrase) "can I pay off the car early" → expected car-loan; rank 3; top: lease, broadband, car-loan
- (paraphrase) "when does the dog need its next jabs" → expected vet; not found; top: boiler, x-lease-12, x-lease-36
- (paraphrase) "how do I stop my fitness subscription" → expected gym; not found; top: payslip, insurance, boiler
- (paraphrase) "is the carbon monoxide detector OK" → expected boiler; rank 10; top: x-lease-0, x-lease-36, x-lease-12
- (paraphrase) "when do the kids go back to school" → expected school; not found; top: x-policy-2, x-policy-32, x-policy-38
- (paraphrase) "will my internet bill go up" → expected broadband; not found; top: passport, x-policy-32, x-policy-8
- (paraphrase) "who do I phone if the washer breaks" → expected warranty; not found; top: manual, x-lease-30, x-lease-24

## Distance calibration (SEMANTIC_MAX_DISTANCE)

| Set | n | min | p50 | p90 | max |
|---|---|---|---|---|---|
| Correct document (golden queries) | 26 | 0.441 | 0.641 | 0.780 | 0.897 |
| Nearest match, unanswerable queries | 12 | 0.652 | 0.770 | 0.865 | 0.871 |

Nearest match per unanswerable query:

- "jollof rice recipe for twelve people" → broadband at 0.770
- "boarding pass for my flight to Tokyo" → x-policy-38 at 0.652
- "football match results last weekend" → car-loan at 0.865
- "how to repot a cactus" → gym at 0.743
- "guitar chords for a wedding song" → gym at 0.703
- "my daughter’s piano exam certificate" → medical at 0.834
- "tax return for self-employed freelancers" → x-letter-17 at 0.692
- "wedding guest list and seating plan" → x-letter-23 at 0.793
- "bicycle tyre pressure chart" → insurance at 0.871
- "dentist appointment reminder" → medical at 0.848
- "mortgage offer from the building society" → lease at 0.755
- "birth certificate replacement application" → passport at 0.767

R-17 gate (hybrid document and passage recall@10 ≥ 95 %): not applied (fake embedder) — document 72 %, passage 67 %.

## Re-ranking and follow-up rewriting (fake re-ranker: plumbing only)

Passages handed to the answer model: top 10. "Passage@3" = the golden passage is in the top 3.

| Set | Arm | Passage@1 | Passage@3 | Passage@10 | Passage MRR | Document@3 | Retrieval ms p50 / p95 |
|---|---|---|---|---|---|---|---|
| golden (36) | hybrid | 58 % | 61 % | 67 % | 0.60 | 64 % | 12 / 18 |
| golden (36) | hybrid + re-rank | 61 % | 64 % | 67 % | 0.62 | 72 % | 13 / 18 |
| follow-ups (15) | raw | 27 % | 40 % | 67 % | 0.36 | 53 % | 14 / 23 |
| follow-ups (15) | heuristic | 40 % | 67 % | 67 % | 0.51 | 87 % | 16 / 22 |
| follow-ups (15) | heuristic + re-rank | 33 % | 67 % | 67 % | 0.48 | 87 % | 15 / 20 |

### Rewrites

- "How much is the rent on my flat?" → "and when does it end?": heuristic "and when does it end? rent flat"
- "How much is the rent on my flat?" → "can I leave before then?": heuristic "can I leave before then? rent flat"
- "When does my home insurance renew?" → "how long do I have to tell them about damage?": heuristic "how long do I have to tell them about damage? home insurance renew"
- "What is my salary at Meridian?" → "how much notice do I have to give?": heuristic "how much notice do I have to give?"
- "How much is my gym membership?" → "how do I cancel it?": heuristic "how do I cancel it? gym membership"
- "How much is my gym membership?" → "can I pause it?": heuristic "can I pause it? gym membership"
- "How fast is my fibre broadband?" → "will the price go up?": heuristic "will the price go up? fast fibre broadband"
- "How fast is my fibre broadband?" → "what if I leave early?": heuristic "what if I leave early? fast fibre broadband"
- "What did the clinic say about my blood test?" → "when do I go back?": heuristic "when do I go back? clinic say blood test"
- "When was Biscuit vaccinated?" → "when is the next one due?": heuristic "when is the next one due? biscuit vaccinated"
- "When was my boiler last serviced?" → "and the next one?": heuristic "and the next one? boiler last serviced"
- "What does my washing machine guarantee cover?" → "how do I claim on it?": heuristic "how do I claim on it? washing machine guarantee cover"
- "How much is my car finance payment?" → "can I pay it off early?": heuristic "can I pay it off early? car finance payment"
- "How much do I owe Rowan Supplies?" → "when is it due?": heuristic "when is it due? owe rowan supplies"
- "When does the autumn term start?" → "and half term?": heuristic "and half term? autumn start"
