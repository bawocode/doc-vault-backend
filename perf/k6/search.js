// Load test (Stage 11): search and reading paths on a 5,000-document library (perf/seed-perf.sql).
// Budgets (PERF-1/2) as thresholds; on this Intel Mac they are a baseline, confirmed on staging.
//   docker run --rm -i --add-host host.docker.internal:host-gateway \
//     -e BASE=http://host.docker.internal:3000 -e TOKEN=<access token> grafana/k6 run - < perf/k6/search.js
import http from 'k6/http';
import { check } from 'k6';

const BASE = __ENV.BASE || 'http://host.docker.internal:3000';
const AUTH = { headers: { Authorization: `Bearer ${__ENV.TOKEN}` } };
const WORDS = ['lease', 'rent', 'deposit', 'insurance', 'excess', 'renewal', 'salary', 'notice', 'mortgage', 'boiler',
  'warranty', 'passport', 'council tax', 'water bill', 'gas', 'bank statement', 'loan interest', 'refund', 'flight', 'licence'];
const pick = () => WORDS[Math.floor(Math.random() * WORDS.length)];

export const options = {
  scenarios: {
    lexical: { executor: 'constant-arrival-rate', exec: 'lexical', rate: 20, timeUnit: '1s', duration: '60s', preAllocatedVUs: 20, maxVUs: 60 },
    semantic: { executor: 'constant-arrival-rate', exec: 'semantic', rate: 3, timeUnit: '1s', duration: '60s', preAllocatedVUs: 10, maxVUs: 30 },
    reading: { executor: 'constant-arrival-rate', exec: 'reading', rate: 10, timeUnit: '1s', duration: '60s', preAllocatedVUs: 10, maxVUs: 40 },
  },
  thresholds: {
    'http_req_duration{scenario:lexical}': ['p(95)<400'],
    'http_req_duration{scenario:semantic}': ['p(95)<400'],
    'http_req_duration{scenario:reading}': ['p(95)<400'],
    'http_req_failed': ['rate<0.01'],
  },
};

export function lexical() {
  const r = http.get(`${BASE}/v1/search/lexical?q=${encodeURIComponent(pick())}&limit=20`, AUTH);
  check(r, { 'lexical 200': (x) => x.status === 200 });
}

export function semantic() {
  const r = http.get(`${BASE}/v1/search/semantic?q=${encodeURIComponent(`what does it say about ${pick()}`)}&limit=20`, AUTH);
  check(r, { 'semantic 200': (x) => x.status === 200 });
}

export function reading() {
  const r = http.get(`${BASE}/v1/sync?limit=200`, AUTH);
  check(r, { 'sync 200': (x) => x.status === 200 });
}
