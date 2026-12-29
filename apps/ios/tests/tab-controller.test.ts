import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';

// Swift calls these by name, so a library update that renames one would build fine and leave the tabs opening late or not at all
test('react-native-screens still lets native code open a tab and hear about it', () => {
  const ios = join(dirname(createRequire(import.meta.url).resolve('react-native-screens/package.json')), 'ios/tabs/host');
  const controller = readFileSync(join(ios, 'RNSTabBarController.h'), 'utf8');
  for (const name of ['submitSelectionOfTabsScreenWithKey:', 'flushPendingUpdates;', 'addNavigationStateObserver:', 'removeNavigationStateObserver:', '*navigationState;', '*tabsHostComponentView;']) assert.ok(controller.includes(name), name);
  assert.match(readFileSync(join(ios, '../../RNSScreenStack.mm'), 'utf8'), /@implementation RNSScreenStackView[\s\S]*- \(NSArray<UIView \*> \*\)reactSubviews/, 'the pages of a stack in a hidden tab');
  const state = readFileSync(join(ios, 'RNSTabsNavigationState.h'), 'utf8');
  for (const name of ['*selectedScreenKey;', 'didUpdateStateTo:', 'withContext:', 'rejectedStateUpdate:', 'currentState:', 'withReason:', 'preventedSelectionOf:']) assert.ok(state.includes(name), name);
});
