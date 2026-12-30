import assert from 'node:assert/strict';
import test from 'node:test';
import { deviceOf } from '../src/lib/device.ts';

const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15';

for (const [name, agent, touch, device] of [
	['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15', 5, 'iphone'],
	['iPad, which says it is a Mac', mac, 5, 'iphone'],
	['Mac', mac, 0, 'mac'],
	['Android phone', 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36', 5, 'android'],
	['Windows with a touch screen', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0 Safari/537.36', 10, 'windows'],
	['Linux', 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0', 0, 'linux'],
	['Chromebook', 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/143.0 Safari/537.36', 0, 'other']
] as const) {
	test(name, () => assert.equal(deviceOf(agent, touch), device));
}
