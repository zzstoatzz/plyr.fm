import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const script = readFileSync(new URL('src/desktop.js', import.meta.url), 'utf8');
const endpoint = 'https://typeahead.waow.tech/xrpc/app.bsky.actor.searchActorsTypeahead?q=artist';
function boot(origin = 'tauri://localhost') {
    const window = {
        fetch: (input, init) => init,
        addEventListener: (name, fn) => { window[name] = fn; }
    };
    window.top = window;
    runInNewContext(script, {window, location: {origin, href: origin}, URL, Request, Headers});
    return window;
}

test('desktop typeahead preserves cancellation and other headers', () => {
    const signal = new AbortController().signal;
    const init = {headers: {'X-Client': 'next.plyr.fm', Accept: 'application/json'}, signal};
    const result = boot().fetch(new URL(endpoint), init);
    assert.equal(result.headers.get('X-Client'), 'next.plyr.fm-desktop');
    assert.equal(result.headers.get('Accept'), 'application/json');
    assert.equal(result.signal, signal);
    assert.equal(init.headers['X-Client'], 'next.plyr.fm');
});

test('leave other requests and sign-in providers alone', () => {
    const init = {headers: {}};
    assert.equal(boot('https://id.example').fetch(endpoint, init), init);
    assert.equal(boot().fetch('/search', init), init);
    assert.equal(boot().fetch(endpoint.replace('tech/', 'tech.example/'), init), init);
});

test('every service that answers signed-in requests allows the app', () => {
    for (const [file, setting] of [
        ['services/api/fly.canary.toml', 'CORS_ALLOWED_ORIGINS'],
        ['services/api/fly.jams.toml', 'CORS_ALLOWED_ORIGINS'],
        ['services/audio/wrangler.toml', 'UPLOAD_ALLOWED_ORIGINS']
    ]) {
        const text = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
        const [, origins] = text.match(new RegExp(`${setting} = "([^"]+)"`));
        assert.ok(origins.split(',').includes('tauri://localhost'), file);
    }
});
