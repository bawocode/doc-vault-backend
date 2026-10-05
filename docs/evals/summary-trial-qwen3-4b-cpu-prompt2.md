## qwen3-4b-cpu-prompt2 (`qwen3-4b`)

| Metric | Value |
|---|---|
| Valid output, first try | 100 % |
| Valid output after one corrective retry | 100 % |
| Key facts on the card (recall) | 77 % |
| Category suggestion correct | 88 % |
| Key points citing a passage that doesn't exist | 0 |
| Latency per document: median / max | 49.1 s / 64.9 s |
| Output speed | 5.1 tokens/s |
| Tokens per document: input / output (mean) | 485 / 235 |
| Wall time for 8 documents | 381 s |

### Cards

**lease** — recall 100 %, category Personal ✓, 45.9 s

- Title: Flat 4B Tenancy
- Summary: Tenant can end tenancy early after six months with two months notice.
- Key point [1]: Tenancy starts on 1 September 2026 and ends on 31 August 2027.
- Key point [2]: Rent of £1,250 per month is due in advance by standing order.
- Key point [3]: Deposit of £1,442 is protected and returned within ten days of tenancy end.
- Tags: tenancy, rent, deposit · type: tenancy

**payslip** — recall 67 % (missed: meridian analytics), category Work ✗, 64.9 s

- Title: Payslip Sep 2026
- Summary: Ada Okafor's September 2026 pay details: gross pay £4,875, net pay £3,812.40.
- Key point [1]: Ada Okafor's gross pay for September 2026 is £4,875.00.
- Key point [2]: Total deductions from Ada Okafor's pay include £742.60 income tax and £320.00 national insurance.
- Key point [3]: Ada Okafor's net pay for September 2026 is £3,812.40, paid via bank transfer to account ending 4471.
- Tags: pay, salary, bank, tax, pension · type: payslip

**insurance** — recall 75 % (missed: 30 days), category Personal ✓, 59.1 s

- Title: Home Insurance Policy
- Summary: Chidi Nwosu's home at 14 Harbour Lane, Lekki, Lagos is insured from September 2026 to August 2027.
- Key point [1]: An excess of ₦250,000 applies to each claim, except for glass breakage.
- Key point [2]: Contents are covered up to ₦40,000,000, with accidental damage included.
- Key point [3]: The policy will automatically renew on 1 September 2027 unless canceled 14 days in advance.
- Tags: home, insurance, renewal, claim, coverage · type: insurance policy

**contract** — recall 75 % (missed: meridian analytics), category Work ✓, 49.1 s

- Title: Employment contract
- Summary: Ada Okafor starts work as a Senior Data Analyst on 1 November 2026 with a monthly salary of £58,500.
- Key point [1]: Probation period is 3 months, during which either party can end the contract with one week written notice.
- Key point [3]: After probation, either party can end the contract with 30 days written notice.
- Key point [2]: Annual salary is £58,500, paid monthly in arrears on the last working day of each month.
- Tags: employment, probation, termination · type: employment contract

**invoice** — recall 67 % (missed: 0042), category Finance ✓, 56.1 s

- Title: Office Chair Invoice
- Summary: Meridian Analytics Ltd owes Rowan Supplies Ltd £2,160 for 12 ergonomic office chairs by 31 October 2026.
- Key point [0,1]: Meridian Analytics Ltd must pay £2,160 for 12 office chairs by 31 October 2026.
- Key point [2]: Payment is due within 30 days of the invoice date, with 2% monthly interest for late payments.
- Key point [1]: The invoice includes VAT of £360 on the £1,800 subtotal for 12 chairs at £150 each.
- Tags: office equipment, invoice, payment terms, vat, business · type: invoice

**manual** — recall 100 %, category Manuals ✓, 38.2 s

- Title: Nova X2 Owner's Manual
- Summary: Instructions for setting up and maintaining a Nova X2 smartphone.
- Key point [1]: Fast charging requires a 33 W charger and avoids direct sunlight.
- Key point [2]: Software updates are accessed through Settings › System › Update with a battery above 30%.
- Key point [3]: To force a restart, hold Power and Volume Down together for 10 seconds without data loss.
- Tags: smartphone, manual, setup, charging, software · type: manual

**medical** — recall 100 %, category Personal ✓, 32.1 s

- Title: Clinic Letter
- Summary: Patient advised to start metformin and scheduled for blood test and review appointment
- Key point [1]: Patient to start metformin 500 mg once daily with evening meal
- Key point [2]: Patient to book repeat blood test in week of 23 November 2026
- Key point [2]: Patient to attend review appointment on 3 December 2026
- Tags: medical, treatment, appointment, blood test, care plan · type: medical

**meeting** — recall 33 % (missed: 14 november 2026, 6 percent), category Work ✓, 35.5 s

- Title: Atlas Steering Committee Minutes
- Summary: 82% of services migrated to new platform with launch delayed to November 14, 2026
- Key point [0]: Meeting held on October 2, 2026 with committee members.
- Key point [1]: Data migration delayed two weeks, causing launch to be pushed to November 14, 2026.
- Key point [2]: Budget remained under forecast with contingency funds still intact.
- Tags: project management, migration, budget, launch date · type: minutes
