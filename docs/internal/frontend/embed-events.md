# embed events

A page that embeds plyr.fm can follow what its player is doing, to draw a
visualizer or keep something in time. It carries observations only: a page can't
play, seek, sign in or fetch audio through it. The protocol is experimental and
can change.

## subscribe

Embed a track, collection or radio station and post to its exact origin:

```js
const protocol = 'fm.plyr.embed.experimental.v1';
const origin = 'https://plyr.fm';
const subscription = crypto.randomUUID();
const frame = document.querySelector('iframe');
const subscribe = () => frame.contentWindow.postMessage({
  protocol, type: 'subscribe', subscription, hz: 4
}, origin);
window.addEventListener('message', event => {
  if (event.source !== frame.contentWindow || event.origin !== origin) return;
  const message = event.data;
  if (message?.protocol !== protocol || message.subscription !== subscription) return;
  if (message.type === 'ready') console.log(message.capabilities);
  if (message.type === 'snapshot') console.log(message.state, message.position);
});
frame.addEventListener('load', subscribe);
subscribe();
```

The player may still be starting when the frame loads, so retry every 500 ms
until `ready`, with a limit. To stop, post `{ protocol, type: 'unsubscribe',
subscription }`.

`packages/core/src/embed-events.ts` has the types, `parseEmbedEvent` and
`embedPosition`. A frame has one subscriber, its direct parent; a new
subscription replaces the old one, and opaque origins are refused. `hz` is held
between 1 and 10.

## snapshots

| field | meaning |
|---|---|
| `track` | record URI and CID, or null. The CID names a revision of the record, not the audio bytes |
| `state` | idle, playing, paused, buffering, seeking, ended or error |
| `position`, `duration` | seconds; an unknown duration is null |
| `rate`, `visible` | playback rate, and whether the frame's document is visible |
| `instance`, `discontinuity` | change when the audio is replaced; `discontinuity` also on a seek |
| `sequence` | goes up within a subscription |
| `clock.epochMs` | compare this across documents; `clock.monotonicMs` belongs to the frame |
| `analysis`, `analysisStatus` | live measurements, below. Null means unavailable, not silence |

Interpolate position only while playing and visible, for at most 500 ms. Throw
away what you drew when `instance`, `discontinuity` or the track changes. Short
states can fall between snapshots, so don't treat them as a log.

## live measurements

Add `analysis=live` to the embed URL:

```html
<iframe src="https://plyr.fm/embed/track/TRACK_ID?analysis=live"
  title="audio player" allow="autoplay"></iframe>
```

Works in desktop Chromium without touch input. Everywhere else the player plays
as usual and reports `unsupported-browser`. `analysis` then holds linear `rms`,
three FFT band powers (60–250, 250–2000 and 2000–7500 Hz), `sampleRate` and
`windowSamples`. Scale and smooth them yourself.

| `analysisStatus` | meaning |
|---|---|
| `disabled` | the URL didn't ask for it |
| `unsupported-browser` | not desktop Chromium |
| `unsubscribed`, `awaiting-playback`, `paused`, `buffering`, `background` | nothing to measure right now |
| `gesture-required` | someone has to click in the player first |
| `cors-unavailable`, `capture-unavailable` | this audio can't be measured; it still plays |
| `available` | measurements are coming |

It measures a captured copy of the player's stream. The player keeps its own
output, so stopping the measurement can never stop the sound; keep it that way.

## try and check it

[plyr.fm/experiments/embed](https://plyr.fm/experiments/embed) draws a waveform
and levels from a generated test tone. In `apps/web`, `bun run check:embed` covers the
protocol and `bun run check:embed-live` the measurements. Set
`EMBED_SITE_ORIGIN=https://plyr.fm` to run them against the live site.
