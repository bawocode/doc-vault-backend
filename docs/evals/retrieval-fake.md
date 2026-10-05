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
| Hybrid (RRF) | paraphrase (20) | 35 % | 50 % | 0.31 | 40 % |
| Hybrid (RRF) | all (36) | 64 % | 72 % | 0.62 | 67 % |

Server time per query (median / p95, includes the query embedding unless cached): lexical 7 / 12 ms, semantic 10 / 15 ms, hybrid 13 / 19 ms.

## Misses (hybrid, document not in top 10 or not first)

- (paraphrase) "can I move out before the year is up" → expected lease; not found; top: x-lease-18, x-lease-12, x-lease-24
- (paraphrase) "what did I take home after tax" → expected payslip; not found; top: insurance, x-letter-35, x-letter-23
- (paraphrase) "how quickly must I report a burglary or damage" → expected insurance; rank 2; top: warranty, insurance, boiler
- (paraphrase) "how long before I can quit my job without short notice" → expected contract; rank 6; top: manual, gym, boiler
- (paraphrase) "what am I paid per year at my new job" → expected contract; not found; top: car-loan, payslip, x-letter-47
- (paraphrase) "what happens if I pay the supplier late" → expected invoice; not found; top: x-lease-6, x-lease-24, x-lease-30
- (paraphrase) "diabetes medication tablets dose" → expected medical; not found; top: passport, vet, insurance
- (paraphrase) "when is the project going live" → expected meeting; rank 10; top: x-lease-18, x-lease-36, x-lease-6
- (paraphrase) "can I pay off the car early" → expected car-loan; rank 3; top: lease, broadband, car-loan
- (paraphrase) "when does the dog need its next jabs" → expected vet; not found; top: boiler, x-lease-48, x-lease-30
- (paraphrase) "how do I stop my fitness subscription" → expected gym; not found; top: payslip, insurance, boiler
- (paraphrase) "is the carbon monoxide detector OK" → expected boiler; rank 10; top: x-lease-6, x-lease-12, x-lease-30
- (paraphrase) "when do the kids go back to school" → expected school; not found; top: x-policy-2, x-policy-44, x-policy-14
- (paraphrase) "will my internet bill go up" → expected broadband; not found; top: passport, x-policy-32, x-policy-8
- (paraphrase) "who do I phone if the washer breaks" → expected warranty; not found; top: manual, x-lease-0, x-lease-30
