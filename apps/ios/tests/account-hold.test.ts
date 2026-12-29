import assert from 'node:assert/strict';
import test from 'node:test';
import { accountSlide, accountUnder, holdAccount, onAccountHold } from '../src/account/account-hold.ts';

const view = { top: 500, bottom: 700 };
const rows = [{ did: 'far', top: 592, bottom: 646 }, { did: 'near', top: 646, bottom: 700 }];
const at = (x: number, y: number) => accountUnder({ x, y }, 100, view, rows);

test('a finger is on the row it is over, out to the edge of the screen', () => {
  assert.equal(at(200, 699), 'near');
  assert.equal(at(200, 646), 'near');
  assert.equal(at(389, 645), 'far');
});

test('where the hold began, beside the menu and above the accounts is no account', () => {
  assert.equal(at(350, 730), undefined);
  assert.equal(at(99, 660), undefined);
  assert.equal(at(200, 550), undefined);
});

test('a row scrolled out of the menu cannot be picked', () => {
  assert.equal(accountUnder({ x: 200, y: 490 }, 100, view, [{ did: 'hidden', top: 480, bottom: 534 }]), undefined);
});

test('the menu hears the finger that opened it, and a cancelled touch lets go of nothing', () => {
  const heard: unknown[] = [];
  const stop = onAccountHold({ open: clear => heard.push(clear), over: point => heard.push(point), lift: point => heard.push(point) });
  const event = { nativeEvent: { pageX: 3, pageY: 4 } } as never;
  holdAccount(80);
  accountSlide.onTouchMove(event);
  accountSlide.onTouchEnd(event);
  accountSlide.onTouchCancel();
  assert.deepEqual(heard, [80, { x: 3, y: 4 }, { x: 3, y: 4 }, undefined]);
  stop();
  holdAccount(80);
  assert.equal(heard.length, 4);
});
