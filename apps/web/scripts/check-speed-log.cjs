// The speed log is opt in: off, a slow song and a frozen page send nothing and its code isn't downloaded; on, both arrive with where the time went.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { setup, serve, serveAudio, sideBySide, close } = require('./fixture-catalog.cjs');

(async () => {
  const origin = await serve();
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] }).catch(error => { close(); throw error; });
  const slowAudio = 1_600, frozen = 1_200;
  const took = (report, step) => Number(new RegExp(`${step}=(\\d+)ms`).exec(report.error)?.[1]);
  // a slow machine may really stall at other moments too, and those are rightly sent as well
  const isTheFreeze = report => report.stage === 'stall' && Math.abs(took(report, 'longest') - frozen) < 150;

  async function run(on) {
    const { context, page, errors } = await setup(browser, 390, 844, { phone: true });
    const reports = [], scripts = [];
    page.on('request', request => { if (request.resourceType() === 'script') scripts.push(request.url()); });
    if (on) await page.addInitScript(() => localStorage.setItem('plyr-next:speed-log', 'on'));
    await page.addInitScript(() => {
      window.watching = 0;
      const observe = PerformanceObserver.prototype.observe;
      PerformanceObserver.prototype.observe = function (options) { window.watching++; return observe.call(this, options); };
    });
    await page.route('**/*reportPlaybackProblem*', async route => { reports.push(route.request().postDataJSON()); await route.fulfill({ json: {} }); });
    await page.route('https://panel-fixture.invalid/audio.wav', async route => {
      await new Promise(resolve => setTimeout(resolve, slowAudio));
      await serveAudio(route);
    });
    await page.goto(origin);
    // launching isn't a freeze, and it's counted from when the log's own code has arrived
    if (on) await page.waitForFunction(() => window.watching > 0);
    await page.waitForTimeout(5_500);
    await page.getByTestId('home-track-row').first().getByRole('button', { name: /^Play / }).tap();
    await page.waitForTimeout(slowAudio + 1_500);
    await page.evaluate(ms => { setTimeout(() => { const until = performance.now() + ms; while (performance.now() < until); }); }, frozen);
    // off, nothing should ever come; on, the freeze is sent once the page has been quiet, which takes a slow machine a while
    await page.waitForTimeout(frozen + 4_500);
    if (on) for (const until = Date.now() + 25_000; !reports.some(isTheFreeze) && Date.now() < until;) await page.waitForTimeout(250);
    const watching = await page.evaluate(() => window.watching);
    const chunk = scripts.length;
    await context.close();
    assert.deepEqual(errors, []);
    return { reports, watching, chunk };
  }

  try {
    let off, on;
    await sideBySide([async () => { off = await run(false); }, async () => { on = await run(true); }]);
    assert.deepEqual(off.reports, []);
    assert.equal(off.watching, 0, 'nothing is watched while the speed log is off');
    assert.ok(off.chunk < on.chunk, 'its code is only downloaded when it is on');

    console.log(on.reports.map(report => `${report.stage}: ${report.error}\n  ${report.trail}`).join('\n'));
    const slow = on.reports.find(report => report.stage === 'startup'), freeze = on.reports.find(isTheFreeze);
    assert.ok(slow, 'the slow start is sent');
    assert.ok(freeze, 'the freeze is sent, as long as it was');
    assert.match(slow.error, /^slow start \d+ms by=play /);
    assert.ok(took(slow, 'audio') >= slowAudio - 100, 'the wait is put on the audio');
    assert.ok(took(slow, 'lookup') < 500);
    assert.equal(slow.host, 'panel-fixture.invalid');
    assert.match(freeze.error, /^freeze .* on=\S+ playing=true at=/);
    console.log('the speed log stays out of the way until asked');
  } finally { await browser.close(); close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
