import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeRule, parsePolicy, policyRecord, type Rule } from '../src/access/policy.ts';
import { providerName, receiptProvider, type ReceiptProvider } from '../src/access/providers.ts';
import { waysIn } from '../src/access/ways-in.ts';
import { accessFromRules } from '../src/publishing/upload-access.ts';

const DID = 'did:plc:artist';
const config = { audioSpaceType: 'fm.plyr.audio', policyCollection: 'fm.plyr.policy' };
const SPACE = `at://${DID}/space/fm.plyr.audio/rx`;
const sold: Rule = { kind: 'receipt', provider: 'bazaar', storefront: 'did:web:bazaar.example', product: 'at://did:plc:label/com.example.product/3rx' };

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

test('a receipt rule missing a part, or naming something that is not a record, opens nothing', () => {
  const { kind: _kind, ...fields } = sold as Extract<Rule, { kind: 'receipt' }>;
  for (const broken of [
    { ...fields, provider: 'Bazaar' },
    { ...fields, provider: '' },
    { ...fields, storefront: 'bazaar.example' },
    { ...fields, product: 'https://bazaar.example/rx' },
    { ...fields, product: `at://${DID}` },
    { storefront: fields.storefront, product: fields.product },
  ]) assert.equal(parsePolicy(item(broken), DID, config), undefined, JSON.stringify(broken));
});

test('an unsupported store reads as another store, with nothing to press', () => {
  const elsewhere: Rule = { ...sold as Extract<Rule, { kind: 'receipt' }>, provider: 'elsewhere' };
  assert.equal(describeRule(elsewhere), 'bought on another store');
  const { ways, admitted } = waysIn({ artist: 'darkhart', rules: [{ rule: elsewhere }], viewer: 'did:plc:fan' });
  assert.equal(admitted, false);
  assert.deepEqual(ways, [{ key: 'receipt-0', kind: 'receipt', title: 'buy it on another store', detail: 'then it plays here' }]);
});

test('a supported store is named and links to its checkout', () => {
  const shop: ReceiptProvider = { id: 'bazaar', name: 'bazaar', products: async () => [], checkoutUrl: rule => `https://bazaar.example/buy?product=${encodeURIComponent(rule.product)}` };
  assert.equal(providerName('bazaar', [shop]), 'bazaar');
  assert.equal(receiptProvider('bazaar', [shop])?.checkoutUrl(sold as Extract<Rule, { kind: 'receipt' }>), 'https://bazaar.example/buy?product=at%3A%2F%2Fdid%3Aplc%3Alabel%2Fcom.example.product%2F3rx');
});

test('bazaar is named, so a bazaar rule reads as bought on bazaar', () => {
  assert.equal(describeRule(sold), 'bought on bazaar');
});

test('reopening a queued upload keeps its store sale as a ticked product', () => {
  const { kind: _kind, ...fields } = sold as Extract<Rule, { kind: 'receipt' }>;
  assert.deepEqual(accessFromRules([{ kind: 'supporter' }, sold]).ways, [{ kind: 'receipt', ...fields }, { kind: 'supporter' }]);
});
