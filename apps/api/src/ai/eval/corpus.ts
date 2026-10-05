import type { SummariseInput } from '../../summarise/summary.schema.js';

/** A synthetic document for the summary trial: what the read stage would produce, plus what a good card must say. */
export interface TrialDoc {
  id: string;
  input: SummariseInput;
  /** Facts a good card mentions (case-insensitive substrings; any alternative in a group counts). */
  facts: string[][];
  expectedCategory: string | null;
}

const CATS = ['Work', 'Finance', 'Personal', 'Manuals'];

function doc(
  id: string,
  filename: string,
  expectedCategory: string | null,
  facts: string[][],
  passages: [number, string, string][],
): TrialDoc {
  return {
    id,
    expectedCategory,
    facts,
    input: {
      title: filename.replace(/\.[a-z]+$/, ''),
      filename,
      categories: CATS,
      passages: passages.map(([page, heading, text], ordinal) => ({ ordinal, page, heading, text })),
    },
  };
}

/** Eight realistic documents (all names, addresses and numbers invented). */
export const CORPUS: TrialDoc[] = [
  doc(
    'lease',
    'Flat 4B tenancy.pdf',
    'Personal',
    [
      ['flat 4b', '22 rowan court'],
      ['1 september 2026', '1 sep 2026'],
      ['£1,250', '1,250'],
      ['two months', '2 months'],
    ],
    [
      [
        1,
        'Assured Shorthold Tenancy Agreement',
        'This agreement is made on 18 August 2026 between Harbour Lettings Ltd (the Landlord) and Ada Okafor (the Tenant) for the property Flat 4B, 22 Rowan Court, Leeds LS6 2QT.',
      ],
      [
        2,
        '1. Term',
        'The tenancy is for a fixed term of twelve months beginning on 1 September 2026 and ending on 31 August 2027.',
      ],
      [
        2,
        '2. Rent',
        'The rent is £1,250 per calendar month, payable in advance on the first day of each month by standing order.',
      ],
      [
        3,
        '3. Deposit',
        'A deposit of £1,442 is held in the Deposit Protection Service. It will be returned within ten days of the end of the tenancy, less any agreed deductions.',
      ],
      [
        5,
        '8. Ending the tenancy',
        'After the first six months, the Tenant may end this agreement early by giving the Landlord two months written notice.',
      ],
    ],
  ),
  doc(
    'payslip',
    'Payslip Sep 2026.pdf',
    'Finance',
    [['september 2026', 'sep 2026'], ['£3,812.40', '3,812.40', '3812.40'], ['meridian analytics']],
    [
      [
        1,
        'Payslip',
        'Meridian Analytics Ltd. Employee: Ada Okafor, employee number 00417. Pay period: September 2026. Pay date: 30 September 2026.',
      ],
      [1, 'Payments', 'Basic salary £4,875.00. Overtime £0.00. Gross pay £4,875.00.'],
      [
        1,
        'Deductions',
        'Income tax £742.60. National Insurance £320.00. Pension contribution 5 percent £243.75. Total deductions £1,306.35.',
      ],
      [
        1,
        'Net pay',
        'Net pay £3,812.40 paid by bank transfer to account ending 4471. Year-to-date gross pay £24,375.00.',
      ],
    ],
  ),
  doc(
    'insurance',
    'Home insurance policy.pdf',
    'Personal',
    [
      ['14 harbour lane'],
      ['₦250,000', '250,000'],
      ['1 september 2027', '1 sep 2027'],
      ['30 days', 'thirty days'],
    ],
    [
      [
        1,
        'Home Insurance Policy · Schedule',
        'Policyholder: Chidi Nwosu. Property insured: 14 Harbour Lane, Lekki, Lagos. Period of cover: 1 September 2026 to 31 August 2027.',
      ],
      [
        3,
        '2. What you pay',
        'An excess of ₦250,000 applies to each claim under this policy, except claims for glass breakage, where no excess is payable.',
      ],
      [
        3,
        '1. Your cover at a glance',
        'Buildings are covered for the rebuild cost. Contents are covered up to ₦40,000,000. Accidental damage is included.',
      ],
      [
        7,
        '5. Renewal',
        'This policy renews on 1 September 2027 unless you cancel in writing at least 14 days before that date.',
      ],
      [
        7,
        '6. Making a claim',
        'Tell us as soon as reasonably possible, and in any case within 30 days of discovering the loss or damage.',
      ],
    ],
  ),
  doc(
    'contract',
    'Employment contract.pdf',
    'Work',
    [
      ['meridian analytics'],
      ['1 november 2026', '1 nov 2026'],
      ['three months', '3 months', 'three-month', '3-month'],
      ['30 days', 'thirty days'],
    ],
    [
      [
        1,
        'Contract of Employment',
        'This contract is between Meridian Analytics Ltd and Ada Okafor. Your employment begins on 1 November 2026. Your job title is Senior Data Analyst.',
      ],
      [
        2,
        '3. Probation',
        'The first three months of employment are a probationary period. During probation either party may end the contract with one week written notice.',
      ],
      [
        3,
        '4. Salary',
        'Your annual salary is £58,500, paid monthly in arrears on the last working day of each month.',
      ],
      [
        7,
        '9. Termination',
        'After the probationary period, either party may end this agreement by giving 30 days written notice.',
      ],
    ],
  ),
  doc(
    'invoice',
    'INV-0042.pdf',
    'Finance',
    [
      ['0042', 'inv-0042'],
      ['£2,160', '2,160'],
      ['30 days', 'thirty days', '31 october 2026', '31 oct 2026'],
    ],
    [
      [
        1,
        'Invoice INV-0042',
        'Rowan Supplies Ltd, 9 Mill Street, Bradford. Invoice to: Meridian Analytics Ltd. Invoice date: 1 October 2026. Due date: 31 October 2026.',
      ],
      [
        1,
        'Items',
        'Twelve ergonomic office chairs at £150.00 each, subtotal £1,800.00. VAT at 20 percent £360.00. Total due £2,160.00.',
      ],
      [
        1,
        'Payment terms',
        'Payment is due within 30 days of the invoice date. Late payments accrue interest at 2 percent per month.',
      ],
    ],
  ),
  doc(
    'manual',
    'Nova X2 manual.pdf',
    'Manuals',
    [['nova x2'], ['10 seconds', '10 s', 'ten seconds'], ['33 w', '33w', '33-watt']],
    [
      [
        1,
        "Nova X2 Owner's Manual",
        'Thank you for choosing the Nova X2 smartphone. This manual covers setup, battery care, software updates and troubleshooting.',
      ],
      [
        14,
        'Battery care',
        'Fast charging requires the supplied 33 W charger. Avoid leaving the phone in direct sunlight while charging.',
      ],
      [
        41,
        'Software updates',
        'Updates are installed from Settings › System › Update. Keep the battery above 30 percent during an update.',
      ],
      [
        77,
        'Troubleshooting',
        'If the phone stops responding, hold Power and Volume Down together for 10 seconds to force a restart. Your data is not erased.',
      ],
    ],
  ),
  doc(
    'medical',
    'Clinic letter.pdf',
    'Personal',
    [['metformin'], ['3 december 2026', '3 dec 2026'], ['blood test', 'hba1c']],
    [
      [
        1,
        'Westfield Medical Practice',
        'Dear Ms Okafor, following your appointment on 28 September 2026 with Dr Patel, we are writing to confirm your care plan.',
      ],
      [
        1,
        'Care plan',
        'Your HbA1c blood test result was 52 mmol/mol. Please start metformin 500 mg once daily with your evening meal.',
      ],
      [
        1,
        'Next steps',
        'Please book a repeat blood test for the week of 23 November 2026 and a review appointment on 3 December 2026.',
      ],
    ],
  ),
  doc(
    'meeting',
    'Atlas steering minutes.docx',
    'Work',
    [['atlas'], ['14 november 2026', '14 nov 2026', '14 nov'], ['6 percent', '6%', '6 %']],
    [
      [
        1,
        'Atlas Programme · Steering Committee Minutes',
        'Meeting held on 2 October 2026. Attendees: K. Mensah (chair), A. Okafor, J. Silva, R. Park.',
      ],
      [
        1,
        'Status',
        '82 percent of services have migrated to the new platform. The data-layer migration ran two weeks late, so launch moves to 14 November 2026.',
      ],
      [
        2,
        'Budget',
        'Spend is 6 percent under forecast at the end of September. The contingency remains untouched.',
      ],
      [
        2,
        'Actions',
        'J. Silva to confirm the revised cut-over plan by 9 October 2026. R. Park to brief the support team before launch.',
      ],
    ],
  ),
];
