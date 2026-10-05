## qwen3-4b-cpu-final (`qwen3-4b`)

| Metric | Value |
|---|---|
| Valid output, first try | 100 % |
| Valid output after one corrective retry | 100 % |
| Key facts on the card (recall) | 85 % |
| Category suggestion correct | 75 % |
| Key points citing a passage that doesn't exist | 0 |
| Latency per document: median / max | 39.8 s / 46.8 s |
| Output speed | 6.2 tokens/s |
| Tokens per document: input / output (mean) | 501 / 242 |
| Wall time for 8 documents | 314 s |

### Cards

**lease** — recall 75 % (missed: two months), category Personal ✓, 46.8 s

- Title: Flat 4B Tenancy
- Summary: Tenancy agreement for Flat 4B in Leeds from 1 September 2026 to 31 August 2027 with monthly rent of £1,250 and a deposit of £1,442.
- Key point [1]: The tenancy starts on 1 September 2026 and ends on 31 August 2027.
- Key point [2]: Rent is £1,250 per month, paid in advance by standing order.
- Key point [3]: A deposit of £1,442 is held in a protection service and returned within ten days of the tenancy ending.
- Tags: tenancy, rent, deposit · type: lease

**payslip** — recall 67 % (missed: meridian analytics), category Work ✗, 39.8 s

- Title: Payslip Sep 2026
- Summary: September 2026 pay slip for Ada Okafor showing gross pay of £4,875 and net pay of £3,812.40.
- Key point [0]: Pay period for September 2026 ended on 30 September 2026.
- Key point [1]: Basic salary was £4,875.00 with no overtime pay.
- Key point [2]: Total deductions of £1,306.35 included income tax, national insurance, and pension contribution.
- Tags: employee, salary, deductions, bank transfer, pension · type: payslip

**insurance** — recall 75 % (missed: 30 days), category Finance ✗, 41.4 s

- Title: Home insurance policy
- Summary: Home insurance for 14 Harbour Lane, Lekki, Lagos, covering buildings and contents with an annual excess of ₦250,000.
- Key point [0]: The policy is valid from 1 September 2026 to 31 August 2027.
- Key point [1]: An excess of ₦250,000 applies to each claim, except for glass breakage.
- Key point [3]: The policy will renew on 1 September 2027 unless cancelled in writing at least 14 days before that date.
- Tags: home, insurance, renewal, excess, claim · type: insurance policy

**contract** — recall 100 %, category Work ✓, 37.2 s

- Title: Employment contract
- Summary: Employment contract between Meridian Analytics Ltd and Ada Okafor starting 1 November 2026 with a salary of £58,500 annual, paid monthly.
- Key point [1]: Probation period of three months with one-week written notice for termination.
- Key point [2]: Annual salary of £58,500 paid monthly in arrears on the last working day of each month.
- Key point [3]: After probation, either party may terminate the contract with 30 days written notice.
- Tags: employment, probation, salary, termination · type: employment contract

**invoice** — recall 67 % (missed: 0042), category Finance ✓, 41.3 s

- Title: Invoice for Office Chairs
- Summary: Meridian Analytics Ltd owes Rowan Supplies Ltd £2,160 for 12 ergonomic office chairs with 20% VAT, due by 31 October 2026.
- Key point [0,1]: Meridian Analytics Ltd must pay £2,160 by 31 October 2026.
- Key point [1]: The invoice includes 12 chairs at £150 each, totaling £1,800 before VAT.
- Key point [2]: Late payments incur 2% monthly interest.
- Tags: office furniture, invoice, vAT, payment terms · type: invoice

**manual** — recall 100 %, category Manuals ✓, 34.2 s

- Title: Nova X2 manual
- Summary: Manual for the Nova X2 smartphone covering setup, battery care, software updates, and troubleshooting.
- Key point [1]: Fast charging requires a 33 W charger and avoids direct sunlight.
- Key point [2]: Software updates are installed via Settings › System › Update with a battery above 30 percent.
- Key point [3]: To force a restart, hold Power and Volume Down together for 10 seconds without data loss.
- Tags: smartphone, manual, battery, software, troubleshooting · type: manual

**medical** — recall 100 %, category Personal ✓, 35.0 s

- Title: Clinic Letter
- Summary: A letter from Westfield Medical Practice confirming a care plan for a patient with a HbA1c result of 52 mmol/mol, including medication and follow-up tests.
- Key point [1]: Start metformin 500 mg once daily with the evening meal.
- Key point [2]: Book a repeat blood test for the week of 23 November 2026.
- Key point [2]: Schedule a review appointment on 3 December 2026.
- Tags: medical, care plan, blood test · type: clinic letter

**meeting** — recall 100 %, category Work ✓, 38.1 s

- Title: Atlas Steering Committee Minutes
- Summary: Status update on a software migration project with a launch date of 14 November 2026 and budget under forecast.
- Key point [1]: The project is 82% migrated to the new platform, with a launch date delayed to 14 November 2026.
- Key point [2]: Budget is 6% under forecast at the end of September, with no contingency spent.
- Key point [3]: J. Silva must confirm the revised cut-over plan by 9 October 2026, and R. Park must brief the support team before launch.
- Tags: software, migration, launch, budget, project · type: minutes
