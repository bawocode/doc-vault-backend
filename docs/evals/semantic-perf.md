# Semantic search benchmark (PERF-1)

825,000 chunks across 7 users in one database (1024-d halfvec, clustered synthetic vectors). HNSW m=16, ef_construction=64; queries use iterative relaxed-order scan, re-sorted. Postgres 16.15, pgvector 0.8.7, shared_buffers 1GB, in Docker on a 12-thread Intel Mac shared with other projects' containers.

HNSW build over all chunks: **3.6 min** (maintenance_work_mem 2GB, 6 parallel workers).

## Exact scan vs HNSW, by library size (database time incl. the size check, ms, p50 / p95; recall@10 of HNSW vs exact)

| User | Chunks | Filter | Exact | HNSW ef=100 | recall@10 | HNSW ef=200 | recall@10 | ef=100 short results |
|---|---|---|---|---|---|---|---|---|
| big | 600,000 | none | 3571 / 9239 | 83 / 131 | 97.3 % (min 90 %) | 27 / 43 | 97.3 % (min 90 %) | 0 / 15 |
| big | 600,000 | category (2% of docs) | 911 / 968 | 102 / 187 | 100.0 % (min 100 %) | 50 / 70 | 100.0 % (min 100 %) | 0 / 40 |
| m5k | 5,000 | none | 32 / 39 | 32 / 52 | 100.0 % (min 100 %) | 28 / 39 | 100.0 % (min 100 %) | 0 / 40 |
| m5k | 5,000 | category (2% of docs) | 10 / 11 | 20 / 28 | 100.0 % (min 100 %) | 20 / 28 | 100.0 % (min 100 %) | 0 / 40 |
| m20k | 20,000 | none | 89 / 120 | 58 / 133 | 100.0 % (min 100 %) | 56 / 80 | 100.0 % (min 100 %) | 0 / 40 |
| m20k | 20,000 | category (2% of docs) | 25 / 28 | 27 / 33 | 100.0 % (min 100 %) | 26 / 30 | 100.0 % (min 100 %) | 0 / 40 |
| m50k | 50,000 | none | 204 / 254 | 105 / 218 | 91.0 % (min 0 %) | 41 / 54 | 91.0 % (min 0 %) | 0 / 40 |
| m50k | 50,000 | category (2% of docs) | 42 / 46 | 22 / 27 | 100.0 % (min 100 %) | 24 / 31 | 100.0 % (min 100 %) | 0 / 40 |
| m100k | 100,000 | none | 402 / 456 | 71 / 119 | 93.7 % (min 80 %) | 26 / 35 | 93.7 % (min 80 %) | 0 / 40 |
| m100k | 100,000 | category (2% of docs) | 85 / 97 | 27 / 55 | 100.0 % (min 100 %) | 25 / 32 | 100.0 % (min 100 %) | 0 / 40 |

## End to end: GET /v1/search/semantic for the 600,000-chunk user (production config, ms, p50 / p95)

| Filter | Server time (query embedding cached) |
|---|---|
| none | 95 / 113 |
| category (2% of docs) | 85 / 129 |

Of which the per-query chunk count (exact-vs-HNSW decision): 35 / 39 ms.

PERF-1, semantic leg only (p95 < 400 ms, query embedding cached): **met** (worst p95 129 ms). The lexical leg at this size is not measured here (synthetic chunk text is identical). An uncached query adds the embedding call: 266 / 335 ms (p50 / p95) for Qwen3-Embedding-0.6B on this CPU (docs/evals/retrieval-qwen3-embedding-0.6b.md).

## Before the fixes (first full run, same data)

Worst p95 1,168 ms (NOT met). Causes and fixes:
1. **Full count per query:** counting the user's chunks to choose exact vs HNSW took 830 ms for 600k chunks. It's now bounded (`limit SEMANTIC_EXACT_SCAN_MAX + 1`) and takes 35 ms.
2. **Results not re-sorted:** relaxed-order iterative scan returned neighbours out of order, and we sliced the top 10 unsorted. Big-user recall was 76 %; re-sorted, it's 97 %.
3. **Vectors stored out of line:** vectors in TOAST made exact scans pay an extra lookup per row. Migration 0007 stores them inline (`STORAGE MAIN`), and the exact path ranks on id + vector only, about halving its time.
4. **Exact-scan limit:** with the above, an exact scan of 50k chunks is 204 / 254 ms with perfect recall, while HNSW at that size had one zero-recall query, so `SEMANTIC_EXACT_SCAN_MAX` is now 50,000 (was 20,000).

`ef_search` 200 gave no recall gain over 100 at full size. Its latency column ran after the ef=100 batch on a warm cache, so it isn't a fair comparison. The default stays 100 (`SEMANTIC_EF_SEARCH`).

**Limits of this benchmark:** the big user holds 73 % of all chunks. In production a large user is a much smaller share of a much larger index, so the iterative scan visits more other-tenant rows before it finds enough of the user's own. Watch the HNSW short-result rate (0 here) and recall in production, and raise `hnsw.max_scan_tuples` if needed.
