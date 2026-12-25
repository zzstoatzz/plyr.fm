// @ts-nocheck: sent as source inside the page by edge/first-screen.js, so each function stands alone
/** Shows the first screen, or drops it where the app would draw another page. Runs before any of it is on screen. */
export function paint(hidden) {
  const root = document.documentElement, screen = document.getElementById('first-screen');
  // saved choices that look the same on the first screen: app.html applies the first four before this runs.
  // one that isn't listed may change the page, so it gets the app's own
  const same = ['theme', 'accent', 'font', 'scale', 'playThrough', 'keepPlaying', 'tealScrobbling', 'allowComments', 'atprotoClient', 'iconColors'];
  try {
    const { hiddenTags = hidden, iconPack, ...prefs } = JSON.parse(localStorage.getItem('plyr-next:prefs:active') || localStorage.getItem('plyr-next:prefs') || '{}');
    const usual = Object.keys(prefs).every(name => same.includes(name)) && String(hiddenTags) === String(hidden)
      && !iconPack && !localStorage.getItem('plyr-next:icon-pack') && !root.dataset.nav && !localStorage.getItem('@@atproto/oauth-client-browser(sub)');
    // a slow answer can come after the app has already drawn the page
    if (usual && !document.querySelector('#app #main')) {
      root.dataset.painted = '';
      screen.hidden = false;
      // nothing listens yet: the app presses it once it takes over (src/lib/first-screen.ts)
      screen.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (button) window.plyrPressed = { button, at: performance.now() };
      });
      return;
    }
  } catch {}
  document.getElementById('first-styles').remove();
}

/** Gives each cover the copy the app would ask for (src/lib/ui/Artwork.svelte lists them, smallest first). */
export function covers() {
  const screen = document.getElementById('first-screen');
  if (screen.hidden) return screen.remove();
  for (const image of screen.querySelectorAll('img[data-covers]')) {
    const width = Math.round(image.parentElement.getBoundingClientRect().width) * devicePixelRatio;
    const copies = JSON.parse(image.dataset.covers);
    if (width) image.src = (copies.find(([size]) => size >= width) ?? copies.at(-1))[1];
  }
}
