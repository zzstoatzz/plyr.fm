import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { StackRouter as buildStackRouter } from 'expo-router/build/react-navigation/routers/StackRouter';
import { takeOut } from '../src/leave-stack.ts';

const require = createRequire(import.meta.url);
const { StackRouter } = require('expo-router/build/react-navigation/routers/StackRouter') as { StackRouter: typeof buildStackRouter };
const router = StackRouter({});
type Stack = Parameters<typeof router.getStateForAction>[0];
const options = { routeNames: ['index', 'login', 'settings'], routeParamList: {}, routeGetIdList: {} };

function stack(...pages: string[]) {
  return { key: 'tab', type: 'stack', stale: false, index: pages.length - 1, routeNames: options.routeNames, routes: pages.map(name => ({ name, key: name })) } as Stack;
}

// through the router's own stack, so an expo-router that reads the action differently fails here
function after(state: Stack) {
  const action = takeOut(state, 'login');
  assert.ok(action);
  const result = router.getStateForAction(state, action, options);
  assert.ok(result && 'state' in result && result.state);
  return result.state.routes.map(route => route.name);
}

test('the sign-in page comes out of the tab it was opened in', () => {
  assert.deepEqual(after(stack('index', 'login')), ['index']);
});

test('a page opened over it stays', () => {
  assert.deepEqual(after(stack('index', 'login', 'settings')), ['index', 'settings']);
});

test('a sign-in page that is gone, or is all the tab has, is left alone', () => {
  assert.equal(takeOut(stack('index', 'settings'), 'login'), undefined);
  assert.equal(takeOut(stack('login'), 'login'), undefined);
  assert.equal(takeOut(undefined, 'login'), undefined);
});
