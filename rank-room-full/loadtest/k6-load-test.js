/* Rank Room read-only load test for k6 (https://k6.io).
 *
 * Usage:
 *   k6 run loadtest/k6-load-test.js
 *   BASE_URL=http://127.0.0.1:3011 PROFILE=load k6 run loadtest/k6-load-test.js
 *   SESSION_TOKEN=... INCLUDE_ME=true BASE_URL=... PROFILE=smoke k6 run loadtest/k6-load-test.js
 *   k6 run --summary-export=loadtest/reports/k6-summary.json loadtest/k6-load-test.js
 *
 * Only GET requests are sent; the script never logs in or mutates data.
 * Default paths are static assets + /api/health (exempt from API rate limiting).
 * If you add /api/* probes, remember the production limiter allows 120 requests/min
 * per IP, so keep smoke/low profiles or run against a local server with raised limits.
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'https://rank-room-production.up.railway.app').replace(/\/+$/, '');
const PROFILE = String(__ENV.PROFILE || 'smoke').toLowerCase();
const SESSION_TOKEN = __ENV.SESSION_TOKEN || '';

const PROFILES = {
  // targets are request arrivals per second
  smoke: [
    { duration: '10s', target: 2 },
    { duration: '20s', target: 6 },
    { duration: '10s', target: 0 },
  ],
  load: [
    { duration: '20s', target: 5 },
    { duration: '60s', target: 20 },
    { duration: '15s', target: 0 },
  ],
  stress: [
    { duration: '20s', target: 10 },
    { duration: '60s', target: 50 },
    { duration: '20s', target: 0 },
  ],
};

const stages = PROFILES[PROFILE] || PROFILES.smoke;
const successRate = new Rate('rankroom_success_rate');

export const options = {
  scenarios: {
    read_only_browsing: {
      executor: 'ramping-arrival-rate',
      startRate: 1,
      timeUnit: '1s',
      preAllocatedVUs: 10,
      maxVUs: 60,
      stages,
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<800', 'p(99)<2000'],
    rankroom_success_rate: ['rate>0.99'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const PATHS = [
  { path: '/', weight: 4 },
  { path: '/style.css?v=4', weight: 2 },
  { path: '/js/core.js?v=3', weight: 2 },
  { path: '/js/auth.js?v=3', weight: 1 },
  { path: '/js/landing.js?v=3', weight: 1 },
  { path: '/favicon.svg', weight: 1 },
  { path: '/api/health', weight: 2 },
];
if (__ENV.INCLUDE_ME === 'true' && SESSION_TOKEN) {
  PATHS.push({ path: '/api/auth/me', weight: 1 });
}

function pickPath() {
  const total = PATHS.reduce((sum, item) => sum + item.weight, 0);
  let roll = Math.random() * total;
  for (const item of PATHS) {
    roll -= item.weight;
    if (roll <= 0) return item;
  }
  return PATHS[PATHS.length - 1];
}

export function setup() {
  console.log(`Rank Room k6 load test | target=${BASE_URL} | profile=${PROFILE} | sessionToken=${SESSION_TOKEN ? 'provided' : 'not provided'}`);
  if (BASE_URL.includes('.railway.app')) {
    console.log('Railway Free: single replica and limited monthly credit - keep production runs short and low-rate.');
  }
}

export default function () {
  const chosen = pickPath();
  const headers = {
    'user-agent': 'RankRoom-Authorized-k6-LoadTest/1.0',
    accept: 'text/html,application/json,text/css,application/javascript,image/svg+xml,*/*;q=0.8',
  };
  if (SESSION_TOKEN) headers['x-session-token'] = SESSION_TOKEN;

  const res = http.get(`${BASE_URL}${chosen.path}`, {
    headers,
    tags: { path: chosen.path.split('?')[0] },
    timeout: '15s',
  });

  const ok = check(res, {
    'status is 200 or 304': (r) => r.status === 200 || r.status === 304,
    'response has body': (r) => r.body && r.body.length > 0,
  });
  successRate.add(ok);
  sleep(0.1);
}
