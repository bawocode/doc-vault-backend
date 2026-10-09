import { CORPUS } from './corpus.js';

/** A retrieval-eval document: id + passages (ordinal = index). Reuses the summary-trial corpus and adds more. */
export interface GoldenDoc {
  id: string;
  title: string;
  passages: { heading: string; text: string }[];
}

/** `exact` queries reuse the document's words; `paraphrase` queries mostly don't (where semantic search must help). */
export interface GoldenQuery {
  q: string;
  doc: string;
  passage: number;
  kind: 'exact' | 'paraphrase';
}

const fromTrial: GoldenDoc[] = CORPUS.map((d) => ({
  id: d.id,
  title: d.input.title,
  passages: d.input.passages.map((p) => ({ heading: p.heading, text: p.text })),
}));

const more: GoldenDoc[] = [
  {
    id: 'car-loan',
    title: 'Car finance agreement',
    passages: [
      {
        heading: 'Agreement',
        text: 'Hire purchase agreement between Northway Motor Finance and Ada Okafor for a 2024 Toyota Corolla, registration LS24 KFD.',
      },
      {
        heading: 'Repayments',
        text: 'Forty-eight monthly instalments of £289.50 are payable on the 5th of each month. The annual percentage rate is 7.9 percent.',
      },
      {
        heading: 'Early settlement',
        text: 'You may settle the agreement early at any time. We will give you a settlement figure that includes a rebate of interest.',
      },
    ],
  },
  {
    id: 'vet',
    title: 'Vet vaccination record',
    passages: [
      {
        heading: 'Patient',
        text: 'Patient: Biscuit, a three year old beagle. Owner: Ada Okafor. Microchip number 981020000123456.',
      },
      {
        heading: 'Vaccinations',
        text: 'Annual booster for distemper, parvovirus and leptospirosis given on 12 March 2026. Next booster due in March 2027.',
      },
      {
        heading: 'Advice',
        text: 'Continue monthly flea and worm treatment. Weight is healthy at 13 kilograms.',
      },
    ],
  },
  {
    id: 'gym',
    title: 'Gym membership terms',
    passages: [
      {
        heading: 'Membership',
        text: 'Your Pulse Fitness membership costs £34.99 per month and includes classes and pool access.',
      },
      {
        heading: 'Cancelling',
        text: 'Membership can be cancelled with one full calendar month of notice, given in writing or through the app.',
      },
      {
        heading: 'Freezing',
        text: 'You can freeze your membership for up to three months a year for a fee of £5 a month.',
      },
    ],
  },
  {
    id: 'passport',
    title: 'Passport renewal letter',
    passages: [
      {
        heading: 'Your application',
        text: 'Your passport renewal application, reference PR-2026-88412, was received on 4 August 2026.',
      },
      {
        heading: 'What happens next',
        text: 'Your new passport will be delivered by courier within three weeks. Your old passport will be returned separately, cancelled.',
      },
    ],
  },
  {
    id: 'boiler',
    title: 'Boiler service report',
    passages: [
      {
        heading: 'Appliance',
        text: 'Worcester Bosch combination boiler, model Greenstar 30i, installed 2019, serviced on 2 September 2026.',
      },
      {
        heading: 'Findings',
        text: 'Flue gas readings were within limits. The pressure relief valve was replaced. Carbon monoxide alarm tested and working.',
      },
      {
        heading: 'Next service',
        text: 'The next annual service is due in September 2027 to keep the manufacturer warranty valid.',
      },
    ],
  },
  {
    id: 'school',
    title: 'School term dates letter',
    passages: [
      {
        heading: 'Term dates',
        text: 'Autumn term starts on Wednesday 3 September 2026 and ends on Friday 19 December 2026. Half term is 27 to 31 October.',
      },
      {
        heading: 'Uniform',
        text: 'All pupils must wear the green blazer and school tie. PE kit is required on Tuesdays and Thursdays.',
      },
    ],
  },
  {
    id: 'broadband',
    title: 'Broadband contract',
    passages: [
      {
        heading: 'Your plan',
        text: 'Fibre 500 broadband at £32 a month for 24 months, with average download speeds of 500 Mbps.',
      },
      {
        heading: 'Price rises',
        text: 'Your monthly price will increase by £3 each April during the contract.',
      },
      {
        heading: 'Leaving early',
        text: 'If you leave before the end of your minimum term, an early termination charge applies for each remaining month.',
      },
    ],
  },
  {
    id: 'warranty',
    title: 'Washing machine warranty',
    passages: [
      {
        heading: 'Cover',
        text: 'Your Bosch Series 6 washing machine is covered by a five year parts and labour guarantee from the date of purchase.',
      },
      {
        heading: 'Exclusions',
        text: 'The guarantee does not cover damage from misuse, limescale, or repairs by unauthorised engineers.',
      },
      {
        heading: 'Claims',
        text: 'To make a claim, call 0344 892 8979 with your proof of purchase and the model and serial number.',
      },
    ],
  },
];

/**
 * Hard negatives: look-alike documents (same kinds, same vocabulary, different facts), so a correct
 * answer has to be found among similar documents, as in a real library. Deterministic (seeded).
 */
function distractors(n: number): GoldenDoc[] {
  let seed = 7;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)]!;
  const names = [
    'Tomi Bello',
    'Grace Mensah',
    'Liam Carter',
    'Sara Ahmed',
    'Kofi Asante',
    'Mia Novak',
    'Ivan Petrov',
    'Zara Khan',
  ];
  const firms = [
    'Kestrel Homes',
    'Bluebird Supplies',
    'Orion Insurance',
    'Atlas Freight',
    'Cedar Lettings',
    'Nimbus Tech',
    'Harbour Bank',
  ];
  const places = ['Bristol', 'Abuja', 'Manchester', 'Accra', 'Cardiff', 'Ibadan', 'Glasgow'];
  const month = () =>
    pick([
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ]);
  const money = () => `£${(100 + Math.floor(rnd() * 4900)).toLocaleString('en-GB')}`;
  const templates: ((i: number) => GoldenDoc)[] = [
    (i) => ({
      id: `x-lease-${i}`,
      title: `Tenancy ${i}`,
      passages: [
        {
          heading: 'Parties',
          text: `Tenancy agreement between ${pick(firms)} and ${pick(names)} for a house in ${pick(places)}.`,
        },
        {
          heading: 'Rent',
          text: `The rent is ${money()} per month, due on the ${1 + Math.floor(rnd() * 27)}th by bank transfer.`,
        },
        {
          heading: 'Repairs',
          text: 'The landlord is responsible for the structure and exterior; the tenant reports faults promptly.',
        },
      ],
    }),
    (i) => ({
      id: `x-invoice-${i}`,
      title: `Invoice ${1000 + i}`,
      passages: [
        {
          heading: 'Invoice',
          text: `Invoice from ${pick(firms)} to ${pick(firms)} dated ${1 + Math.floor(rnd() * 27)} ${month()} 2026.`,
        },
        {
          heading: 'Items',
          text: `Consulting services, ${2 + Math.floor(rnd() * 30)} hours, total ${money()} including VAT.`,
        },
        {
          heading: 'Terms',
          text: `Payment within ${pick(['14', '30', '60'])} days. Bank details are printed on the remittance slip.`,
        },
      ],
    }),
    (i) => ({
      id: `x-policy-${i}`,
      title: `Travel insurance ${i}`,
      passages: [
        {
          heading: 'Schedule',
          text: `Policyholder ${pick(names)}. Single trip to ${pick(places)} in ${month()} 2026.`,
        },
        {
          heading: 'Cover',
          text: `Medical expenses up to ${money()}0. Baggage cover is limited to ${money()}.`,
        },
        {
          heading: 'Claims',
          text: 'Keep receipts for any expense you intend to claim and report thefts to the local police.',
        },
      ],
    }),
    (i) => ({
      id: `x-contract-${i}`,
      title: `Supplier contract ${i}`,
      passages: [
        {
          heading: 'Parties',
          text: `Services agreement between ${pick(firms)} and ${pick(firms)}, effective ${month()} 2026.`,
        },
        {
          heading: 'Fees',
          text: `Monthly fee of ${money()} invoiced in advance; fees are reviewed every twelve months.`,
        },
        {
          heading: 'Confidentiality',
          text: "Each party keeps the other party's information confidential during and after the agreement.",
        },
      ],
    }),
    (i) => ({
      id: `x-manual-${i}`,
      title: `Appliance guide ${i}`,
      passages: [
        {
          heading: 'Welcome',
          text: `Thank you for buying the ${pick(['AirPro', 'CoolMax', 'Vela', 'Torq'])} ${100 + i} ${pick(['air purifier', 'fridge', 'kettle', 'drill'])}.`,
        },
        {
          heading: 'Cleaning',
          text: 'Unplug the appliance before cleaning. Wipe with a damp cloth; do not use solvents.',
        },
        {
          heading: 'Safety',
          text: 'Keep out of reach of children. Use only the supplied cable and adapter.',
        },
      ],
    }),
    (i) => ({
      id: `x-letter-${i}`,
      title: `Council letter ${i}`,
      passages: [
        {
          heading: 'Council tax',
          text: `Your council tax for ${pick(places)} band ${pick(['A', 'B', 'C', 'D'])} is ${money()} for the year.`,
        },
        {
          heading: 'Instalments',
          text: `Pay in ${pick(['ten', 'twelve'])} monthly instalments by direct debit starting in April.`,
        },
        { heading: 'Discounts', text: 'A single person discount of 25 percent applies if you live alone.' },
      ],
    }),
  ];
  return Array.from({ length: n }, (_, i) => templates[i % templates.length]!(i));
}

export const GOLDEN_DOCS: GoldenDoc[] = [...fromTrial, ...more, ...distractors(50)];

export const GOLDEN_QUERIES: GoldenQuery[] = [
  // exact: the user remembers words from the document
  { q: 'deposit protection service', doc: 'lease', passage: 3, kind: 'exact' },
  { q: 'net pay September', doc: 'payslip', passage: 3, kind: 'exact' },
  { q: 'excess glass breakage', doc: 'insurance', passage: 1, kind: 'exact' },
  { q: 'probationary period one week notice', doc: 'contract', passage: 1, kind: 'exact' },
  { q: 'ergonomic office chairs VAT', doc: 'invoice', passage: 1, kind: 'exact' },
  { q: 'force a restart Power Volume Down', doc: 'manual', passage: 3, kind: 'exact' },
  { q: 'metformin 500 mg', doc: 'medical', passage: 1, kind: 'exact' },
  { q: 'contingency forecast', doc: 'meeting', passage: 2, kind: 'exact' },
  { q: 'annual percentage rate', doc: 'car-loan', passage: 1, kind: 'exact' },
  { q: 'distemper parvovirus booster', doc: 'vet', passage: 1, kind: 'exact' },
  { q: 'freeze membership', doc: 'gym', passage: 2, kind: 'exact' },
  { q: 'passport renewal reference', doc: 'passport', passage: 0, kind: 'exact' },
  { q: 'pressure relief valve', doc: 'boiler', passage: 1, kind: 'exact' },
  { q: 'half term October', doc: 'school', passage: 0, kind: 'exact' },
  { q: 'early termination charge', doc: 'broadband', passage: 2, kind: 'exact' },
  { q: 'limescale misuse', doc: 'warranty', passage: 1, kind: 'exact' },
  // paraphrase: the user asks in their own words
  { q: 'how much do I pay each month for the flat', doc: 'lease', passage: 2, kind: 'paraphrase' },
  { q: 'can I move out before the year is up', doc: 'lease', passage: 4, kind: 'paraphrase' },
  { q: 'what did I take home after tax', doc: 'payslip', passage: 3, kind: 'paraphrase' },
  { q: 'how quickly must I report a burglary or damage', doc: 'insurance', passage: 4, kind: 'paraphrase' },
  { q: 'when does my home cover roll over', doc: 'insurance', passage: 3, kind: 'paraphrase' },
  {
    q: 'how long before I can quit my job without short notice',
    doc: 'contract',
    passage: 3,
    kind: 'paraphrase',
  },
  { q: 'what am I paid per year at my new job', doc: 'contract', passage: 2, kind: 'paraphrase' },
  { q: 'what happens if I pay the supplier late', doc: 'invoice', passage: 2, kind: 'paraphrase' },
  { q: 'my phone is frozen and will not respond', doc: 'manual', passage: 3, kind: 'paraphrase' },
  { q: 'which plug do I need for quick charging', doc: 'manual', passage: 1, kind: 'paraphrase' },
  { q: 'diabetes medication tablets dose', doc: 'medical', passage: 1, kind: 'paraphrase' },
  { q: 'when is the project going live', doc: 'meeting', passage: 1, kind: 'paraphrase' },
  { q: 'can I pay off the car early', doc: 'car-loan', passage: 2, kind: 'paraphrase' },
  { q: 'when does the dog need its next jabs', doc: 'vet', passage: 1, kind: 'paraphrase' },
  { q: 'how do I stop my fitness subscription', doc: 'gym', passage: 1, kind: 'paraphrase' },
  { q: 'when will my new travel document arrive', doc: 'passport', passage: 1, kind: 'paraphrase' },
  { q: 'is the carbon monoxide detector OK', doc: 'boiler', passage: 1, kind: 'paraphrase' },
  { q: 'when do the kids go back to school', doc: 'school', passage: 0, kind: 'paraphrase' },
  { q: 'will my internet bill go up', doc: 'broadband', passage: 1, kind: 'paraphrase' },
  { q: 'who do I phone if the washer breaks', doc: 'warranty', passage: 2, kind: 'paraphrase' },
];

/**
 * Queries with no answer in the golden library: their nearest match sets the floor for
 * SEMANTIC_MAX_DISTANCE (a "Related by meaning" row that answers nothing is worse than no row).
 */
export const GOLDEN_NEGATIVES: string[] = [
  'jollof rice recipe for twelve people',
  'boarding pass for my flight to Tokyo',
  'football match results last weekend',
  'how to repot a cactus',
  'guitar chords for a wedding song',
  'my daughter’s piano exam certificate',
  'tax return for self-employed freelancers',
  'wedding guest list and seating plan',
  'bicycle tyre pressure chart',
  'dentist appointment reminder',
  'mortgage offer from the building society',
  'birth certificate replacement application',
];

/**
 * Follow-up questions (Ask conversations): each leans on the previous question, so searching the
 * follow-up alone is ambiguous. Measures the standalone-query rewrite (QUERY_REWRITE).
 */
export interface GoldenFollowUp {
  previous: string;
  q: string;
  doc: string;
  passage: number;
}

export const GOLDEN_FOLLOWUPS: GoldenFollowUp[] = [
  { previous: 'How much is the rent on my flat?', q: 'and when does it end?', doc: 'lease', passage: 1 },
  { previous: 'How much is the rent on my flat?', q: 'can I leave before then?', doc: 'lease', passage: 4 },
  {
    previous: 'When does my home insurance renew?',
    q: 'how long do I have to tell them about damage?',
    doc: 'insurance',
    passage: 4,
  },
  {
    previous: 'What is my salary at Meridian?',
    q: 'how much notice do I have to give?',
    doc: 'contract',
    passage: 3,
  },
  { previous: 'How much is my gym membership?', q: 'how do I cancel it?', doc: 'gym', passage: 1 },
  { previous: 'How much is my gym membership?', q: 'can I pause it?', doc: 'gym', passage: 2 },
  { previous: 'How fast is my fibre broadband?', q: 'will the price go up?', doc: 'broadband', passage: 1 },
  { previous: 'How fast is my fibre broadband?', q: 'what if I leave early?', doc: 'broadband', passage: 2 },
  {
    previous: 'What did the clinic say about my blood test?',
    q: 'when do I go back?',
    doc: 'medical',
    passage: 2,
  },
  { previous: 'When was Biscuit vaccinated?', q: 'when is the next one due?', doc: 'vet', passage: 1 },
  { previous: 'When was my boiler last serviced?', q: 'and the next one?', doc: 'boiler', passage: 2 },
  {
    previous: 'What does my washing machine guarantee cover?',
    q: 'how do I claim on it?',
    doc: 'warranty',
    passage: 2,
  },
  {
    previous: 'How much is my car finance payment?',
    q: 'can I pay it off early?',
    doc: 'car-loan',
    passage: 2,
  },
  { previous: 'How much do I owe Rowan Supplies?', q: 'when is it due?', doc: 'invoice', passage: 2 },
  { previous: 'When does the autumn term start?', q: 'and half term?', doc: 'school', passage: 0 },
];
