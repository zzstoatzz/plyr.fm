import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEditorExit } from '../src/lib/ui/editor-exit.ts';

function setup() {
	const went: string[] = [], state = { sheet: false };
	const exit = createEditorExit({ replace: async path => { went.push('replace ' + path); }, back: () => { went.push('back'); }, sheetOpen: () => state.sheet });
	const press = (path: string, keys = {}, aliases?: string[]) => {
		let kept = true;
		exit.press({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault: () => { kept = false; }, ...keys }, path, aliases);
		return kept ? 'follows the link' : 'goes back';
	};
	return { exit, went, state, press };
}

test('saving an edit goes back to the page it was opened from, and is done once that is on screen', async () => {
	const { exit, went } = setup();
	exit.navigated('/track/did%3Aplc%3Aa%7Cb');
	let done = false;
	const leaving = exit.leave('/track/did%3Aplc%3Aa|b').then(() => { done = true; });
	await Promise.resolve();
	assert.deepEqual(went, ['back']);
	assert.equal(done, false);
	exit.navigated('/edit-track/x');
	await leaving;
});

test('with another page behind it, or a sheet that back would close, saving replaces the editor', async () => {
	const { exit, went, state } = setup();
	exit.navigated('/portal');
	await exit.leave('/track/a');
	exit.navigated(undefined);
	await exit.leave('/track/a');
	exit.navigated('/track/a');
	state.sheet = true;
	await exit.leave('/track/a');
	assert.deepEqual(went, Array(3).fill('replace /track/a'));
});

test('cancel goes back too, unless the press opens a new tab or leads elsewhere', () => {
	const { exit, press } = setup();
	exit.navigated('/track/1667');
	assert.equal(press('/track/trk_a'), 'follows the link');
	assert.equal(press('/track/trk_a', {}, ['/track/1667']), 'goes back');
	assert.equal(press('/track/1667', { metaKey: true }), 'follows the link');
});
