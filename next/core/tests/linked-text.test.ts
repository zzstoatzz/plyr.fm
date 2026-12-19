import assert from 'node:assert/strict';
import test from 'node:test';
import { hasLinks, linkParts } from '../src/linked-text.ts';

test('a markdown link shows its label and points at its address', () => {
  assert.deepEqual(linkParts('Watch the [video](https://www.youtube.com/watch?v=CrIFMeV7u4E)'), [
    { text: 'Watch the ' },
    { text: 'video', href: 'https://www.youtube.com/watch?v=CrIFMeV7u4E' },
  ]);
});

test('bare addresses link without the punctuation that ends the sentence', () => {
  assert.deepEqual(linkParts('merch at https://shop.example.com/a, and (https://x.example/b).'), [
    { text: 'merch at ' },
    { text: 'https://shop.example.com/a', href: 'https://shop.example.com/a' },
    { text: ', and (' },
    { text: 'https://x.example/b', href: 'https://x.example/b' },
    { text: ').' },
  ]);
});

test('parentheses inside an address stay part of it', () => {
  const parts = linkParts('[wiki](https://en.wikipedia.org/wiki/Bass_(sound))');
  assert.deepEqual(parts, [{ text: 'wiki', href: 'https://en.wikipedia.org/wiki/Bass_(sound)' }]);
});

test('only web addresses become links', () => {
  for (const text of ['[x](javascript:alert(1))', '[mail](mailto:a@b.c)', 'plain words', '[label] (https://a.example) spaced']) {
    const parts = linkParts(text);
    assert.equal(parts.map(part => part.text).join(''), text, text);
  }
  assert.equal(hasLinks(linkParts('[x](javascript:alert(1))')), false);
  assert.equal(hasLinks(linkParts('plain words')), false);
});

test('line breaks and surrounding text survive', () => {
  const text = 'line one\n[two](http://two.example)\nline three';
  const parts = linkParts(text);
  assert.equal(parts.length, 3);
  assert.deepEqual(parts[1], { text: 'two', href: 'http://two.example/' });
  assert.equal(parts[0].text, 'line one\n');
  assert.equal(parts[2].text, '\nline three');
});

test('emphasis marks and capital schemes', () => {
  assert.deepEqual(linkParts('**https://a.example**'), [{ text: '**' }, { text: 'https://a.example', href: 'https://a.example/' }, { text: '**' }]);
  assert.deepEqual(linkParts('HTTPS://A.example/x'), [{ text: 'HTTPS://A.example/x', href: 'https://a.example/x' }]);
});
