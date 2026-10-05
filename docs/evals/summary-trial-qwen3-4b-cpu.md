## qwen3-4b-cpu (`qwen3-4b`)

| Metric | Value |
|---|---|
| Valid output, first try | 100 % |
| Valid output after one corrective retry | 100 % |
| Key facts on the card (recall) | 75 % |
| Category suggestion correct | 88 % |
| Key points citing a passage that doesn't exist | 0 |
| Latency per document: median / max | 54.2 s / 83.7 s |
| Output speed | 4.4 tokens/s |
| Tokens per document: input / output (mean) | 399 / 252 |
| Wall time for 8 documents | 460 s |

### Cards

**lease** — recall 75 % (missed: two months), category Personal ✓, 54.2 s

- Title: Flat 4B Tenancy
- Summary: Ada Okafor's tenancy for Flat 4B from 1 September 2026 to 31 August 2027 with a £1,250 monthly rent and a £1,442 deposit.
- Key point [0]: Agreement signed on 18 August 2026 for Flat 4B.
- Key point [1]: Tenancy runs from 1 September 2026 to 31 August 2027.
- Key point [2]: Monthly rent is £1,250 payable in advance by standing order.
- Tags: tenancy, rent, deposit · type: lease

**payslip** — recall 67 % (missed: meridian analytics), category Work ✗, 83.7 s

- Title: Payslip Sep 2026
- Summary: Ada Okafor's September 2026 pay details: basic salary £4,875, net pay £3,812.40, and total deductions £1,306.35.
- Key point [0]: Employee: Ada Okafor, employee number 00417. Pay period: September 2026. Pay date: 30 September 2026.
- Key point [1]: Basic salary £4,875.00. Overtime £0.00. Gross pay £4,875.00.
- Key point [2]: Income tax £742.60. National Insurance £320.00. Pension contribution 5 percent £243.75. Total deductions £1,306.35.
- Tags: work, finance, personal · type: payslip

**insurance** — recall 50 % (missed: 1 september 2027, 30 days), category Personal ✓, 68.8 s

- Title: Home Insurance Policy
- Summary: Chidi Nwosu's home at 14 Harbour Lane, Lekki, Lagos is insured from September 2026 to August 2027 with coverage details.
- Key point [0]: Policyholder: Chidi Nwosu. Property insured: 14 Harbour Lane, Lekki, Lagos. Period of cover: 1 September 2026 to 31 August 2027.
- Key point [1]: An excess of ₦250,000 applies to each claim under this policy, except claims for glass breakage, where no excess is payable.
- Key point [2]: Buildings are covered for the rebuild cost. Contents are covered up to ₦40,000,000. Accidental damage is included.
- Tags: home, insurance, coverage · type: insurance policy

**contract** — recall 75 % (missed: 30 days), category Work ✓, 54.5 s

- Title: Employment Contract
- Summary: Ada Okafor's employment with Meridian Analytics Ltd starts on 1 November 2026 as a Senior Data Analyst with an annual salary of £58,500.
- Key point [0]: Employment begins on 1 November 2026.
- Key point [1]: Probation period is the first three months.
- Key point [2]: Annual salary is £58,500, paid monthly in arrears.
- Tags: work, employment, salary · type: employment contract

**invoice** — recall 67 % (missed: 0042), category Finance ✓, 51.0 s

- Title: Invoice for Office Chairs
- Summary: Meridian Analytics Ltd is billed £2,160 for twelve ergonomic office chairs with 20% VAT, due by 31 October 2026.
- Key point [0]: Invoice to Meridian Analytics Ltd on 1 October 2026, due by 31 October 2026.
- Key point [1]: Twelve ergonomic office chairs at £150 each, totaling £1,800 with £360 VAT.
- Key point [2]: Payment is due within 30 days, with 2% monthly interest for late payments.
- Tags: invoice, office furniture, vAT, payment terms · type: invoice

**manual** — recall 67 % (missed: 10 seconds), category Manuals ✓, 47.0 s

- Title: Nova X2 Owner's Manual
- Summary: Manual for the Nova X2 smartphone covering setup, battery care, software updates, and troubleshooting.
- Key point [0]: Manual covers setup, battery care, software updates, and troubleshooting.
- Key point [1]: Fast charging requires the supplied 33 W charger.
- Key point [2]: Updates are installed from Settings › System › Update.
- Tags: smartphone, manual, battery, software, troubleshooting · type: manual

**medical** — recall 100 %, category Personal ✓, 49.9 s

- Title: Care Plan Confirmation
- Summary: Confirmation of care plan for Ms Okafor with Dr Patel, including medication and follow-up appointments.
- Key point [0]: Care plan confirmed for Ms Okafor following her appointment with Dr Patel on 28 September 2026.
- Key point [1]: Start metformin 500 mg once daily with evening meal due to HbA1c result of 52 mmol/mol.
- Key point [2]: Repeat blood test scheduled for week of 23 November 2026 and review appointment on 3 December 2026.
- Tags: medical, care, appointment, blood test, medication · type: medical

**meeting** — recall 100 %, category Work ✓, 51.3 s

- Title: Atlas Steering Committee Minutes
- Summary: Steering committee meeting on 2 October 2026 discusses project status and budget updates.
- Key point [0]: Meeting held on 2 October 2026 with attendees including K. Mensah, A. Okafor, J. Silva, and R. Park.
- Key point [1]: 82 percent of services have migrated to the new platform, with a launch date of 14 November 2026 due to a two-week delay.
- Key point [2]: Budget spend is 6 percent under forecast at the end of September, with the contingency fund remaining untouched.
- Tags: project, budget, meeting · type: minutes
