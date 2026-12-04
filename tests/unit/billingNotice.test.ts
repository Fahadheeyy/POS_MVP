// CT-BILL: the register's subscription banner (lib/billing/notice.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { billingNotice, lastDayCovered, lastDayCoveredIso, type BillingState } from '../../lib/billing/notice';

const NOW = new Date('2027-01-15T06:00:00Z');
// A period paid through 20 January (India time) ends at 18:30 UTC that day.
const END_20_JAN = '2027-01-20T18:30:00Z';
const state = (overrides: Partial<BillingState>): BillingState =>
  ({ state: 'active', canSell: true, outlets: 1, users: 3, periodEnd: END_20_JAN, ...overrides });

test('CT-BILL-01 last day covered is shown in India time', () => {
  assert.equal(lastDayCovered(END_20_JAN), '20 Jan 2027');
  assert.equal(lastDayCoveredIso(END_20_JAN), '2027-01-20');
});

test('CT-BILL-02 nothing to say while paid for more than a week', () => {
  assert.equal(billingNotice(null, NOW), null);
  assert.equal(billingNotice(state({ periodEnd: '2027-02-28T18:30:00Z' }), NOW), null);
  assert.equal(billingNotice(state({ state: 'trial', periodEnd: '2027-02-28T18:30:00Z' }), NOW), null);
});

test('CT-BILL-03 warnings before sales stop', () => {
  assert.deepEqual(billingNotice(state({}), NOW), {
    tone: 'warning', title: 'Your subscription is paid until 20 Jan 2027', detail: 'Renew to keep taking orders after that.',
  });
  assert.equal(billingNotice(state({ state: 'trial' }), NOW)?.title, 'Your free trial ends on 20 Jan 2027');
  assert.equal(billingNotice(state({ state: 'past_due' }), NOW)?.title, 'Payment overdue');
  const grace = billingNotice(state({ state: 'grace', periodEnd: '2027-01-12T18:30:00Z', graceEndsAt: '2027-01-19T18:30:00Z' }), NOW);
  assert.equal(grace?.tone, 'warning');
  assert.equal(grace?.title, 'Payment overdue: billing stops after 19 Jan 2027');
});

test('CT-BILL-04 sales stopped: say so, and that records still work', () => {
  for (const [value, title] of [
    ['trial_ended', 'Your free trial has ended'], ['lapsed', 'Your subscription has lapsed'],
    ['suspended', 'Your subscription is suspended'], ['canceled', 'Your subscription was cancelled'],
    ['none', 'No subscription plan is set up for this business'],
  ] as const) {
    const notice = billingNotice(state({ state: value, canSell: false }), NOW);
    assert.equal(notice?.tone, 'blocked');
    assert.equal(notice?.title, title);
    assert.match(notice!.detail, /^New sales are paused\. Orders, refunds, the kitchen display and reports still work\./);
  }
});
