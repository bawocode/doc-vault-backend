# Document Intelligence eval — qwen3-4b-early (2026-10-08)

Synthetic gold set: 12 documents (1 per template × 12 templates). Production prompt, JSON schema and assembly (evidence check, re-parse, relative dates).

| Metric | Value |
|---|---|
| Recall (expected facts found with the right value) | **81.0%** |
| Value accuracy (right value, when the type was reported) | 94.0% |
| Date accuracy | 78.6% |
| Amount accuracy | 100.0% |
| Extra facts per document (not in the answer key; may be valid) | 2.9 |
| Items dropped for an unfound quote | 0.0% of 85 |
| Median-ish latency per document | 72.6 s (mean) |

| Document | Matched | Wrong value | Missing | Extra | Error |
|---|---|---|---|---|---|
| lease-1 | 7/8 | end: 20 March 2027 (want 2027-03-20) | — | 5 |  |
| employment-1 | 5/8 | — | employer, employee, probation_period | 2 |  |
| insurance-1 | 5/7 | start: 03/01/2026 (want 2026-01-03); expiry: 02/01/2027 (want 2027-01-02) | — | 3 |  |
| passport-1 | 4/4 | — | — | 1 |  |
| licence-1 | 2/2 | — | — | 2 |  |
| payslip-1 | 4/4 | — | — | 3 |  |
| bill-1 | 3/5 | — | account_number, provider | 2 |  |
| warranty-1 | 3/3 | — | — | 5 |  |
| loan-1 | 5/6 | — | payment_due | 4 |  |
| tax-1 | 2/3 | — | total_due | 3 |  |
| subscription-1 | 3/4 | — | provider | 2 |  |
| certificate-1 | 4/4 | — | — | 3 |  |
