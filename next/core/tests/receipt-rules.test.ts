import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeRule, parsePolicy, policyRecord, type Rule } from '../src/access/policy.ts';
import { formatProvider, type ReceiptProvider } from '../src/access/providers.ts';
import { waysIn } from '../src/access/ways-in.ts';
import { accessFromRules } from '../src/publishing/upload-access.ts';

const DID = 'did:plc:artist';
const config = { audioSpaceType: 'fm.plyr.audio', policyCollection: 'fm.plyr.policy' };
const SPACE = `at://${DID}/space/fm.plyr.audio/rx`;
const sold: Rule = { kind: 'receipt', format: 'diamonds.whereditgo.bazaar.purchase.receipt', issuer: 'did:web:bazaar.example', good: 'at://did:plc:label/com.example.product/3rx' };

const item = (rule: Record<string, unknown>) => ({ uri: `at://${DID}/fm.plyr.policy/3r`, cid: 'bafy', value: { $type: 'fm.plyr.policy', spaces: [SPACE], rule: { $type: 'fm.plyr.unspecced.receipt', ...rule }, createdAt: '2026-11-30T00:00:00Z' } });

test('a receipt rule reads back the way it was written', () => {
  const record = policyRecord('fm.plyr.policy', [SPACE], sold);
  const parsed = parsePolicy({ uri: `at://${DID}/fm.plyr.policy/3r`, cid: 'bafy', value: record }, DID, config);
  assert.deepEqual(parsed?.rule, sold);
});

test('a receipt rule is written as the experimental type, and only that type reads back', () => {
  assert.equal((policyRecord('fm.plyr.policy', [SPACE], sold).rule as { $type: string }).$type, 'fm.plyr.unspecced.receipt');
  const { kind: _kind, ...fields } = sold as Extract<Rule, { kind: 'receipt' }>;
  for (const $type of ['fm.plyr.policy#receipt', 'fm.plyr.dev.unspecced.receipt']) {
    const record = item(fields);
    assert.equal(parsePolicy({ ...record, value: { ...record.value, rule: { ...fields, $type } } }, DID, config), undefined, $type);
  }
});

test('a rule in the shape written before 2026-12-10 reads as today\'s, marked so the next save rewrites it', () => {
  const { kind: _kind, ...fields } = sold as Extract<Rule, { kind: 'receipt' }>;
  const parsed = parsePolicy(item({ provider: 'bazaar', storefront: fields.issuer, product: fields.good }), DID, config);
  assert.deepEqual(parsed?.rule, { ...sold, legacy: true });
  // and is never written back that way
  const rewritten = policyRecord('fm.plyr.policy', [SPACE], parsed!.rule).rule as Record<string, unknown>;
  assert.deepEqual(Object.keys(rewritten).sort(), ['$type', 'format', 'good', 'issuer']);
});

test('a receipt rule missing a part, or naming something that is not a record, opens nothing', () => {
  const { kind: _kind, ...fields } = sold as Extract<Rule, { kind: 'receipt' }>;
  for (const broken of [
    { ...fields, format: 'not an nsid' },
    { ...fields, format: '' },
    { ...fields, issuer: 'bazaar.example' },
    { ...fields, good: 'https://bazaar.example/rx' },
    { ...fields, good: `at://${DID}` },
    { issuer: fields.issuer, good: fields.good },
    // the older shape, for a store this build doesn't know
    { provider: 'elsewhere', storefront: fields.issuer, product: fields.good },
  ]) assert.equal(parsePolicy(item(broken), DID, config), undefined, JSON.stringify(broken));
});

test('an unsupported store reads as another store, with nothing to press', () => {
  const elsewhere: Rule = { ...sold as Extract<Rule, { kind: 'receipt' }>, format: 'com.example.receipt' };
  assert.equal(describeRule(elsewhere), 'people who bought it on another store');
  const { ways, admitted } = waysIn({ artist: 'darkhart', rules: [{ rule: elsewhere }], viewer: 'did:plc:fan' });
  assert.equal(admitted, false);
  assert.deepEqual(ways, [{ key: 'receipt-0', kind: 'receipt', title: 'buy it on another store', detail: 'then it plays here' }]);
});

test('a supported store is named and links to its checkout', () => {
  const shop: ReceiptProvider = { id: 'bazaar', format: 'com.example.receipt', name: 'bazaar', products: async () => [], checkoutUrl: rule => `https://bazaar.example/buy?product=${encodeURIComponent(rule.good)}` };
  assert.equal(formatProvider('com.example.receipt', [shop])?.name, 'bazaar');
  assert.equal(formatProvider('com.example.receipt', [shop])?.checkoutUrl(sold as Extract<Rule, { kind: 'receipt' }>), 'https://bazaar.example/buy?product=at%3A%2F%2Fdid%3Aplc%3Alabel%2Fcom.example.product%2F3rx');
});

test('bazaar is named, so a bazaar rule reads as people who bought it on bazaar', () => {
  assert.equal(describeRule(sold), 'people who bought it on bazaar');
});

test('reopening a queued upload keeps its store sale as a ticked product', () => {
  const { kind: _kind, ...fields } = sold as Extract<Rule, { kind: 'receipt' }>;
  assert.deepEqual(accessFromRules([{ kind: 'supporter' }, sold]).ways, [{ kind: 'receipt', ...fields }, { kind: 'supporter' }]);
});
