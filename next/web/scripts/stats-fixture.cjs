// getStatsPeople answers for browser checks: likes and playlist adds over a range by a handful of listeners,
// on the fixture catalog's tracks. `end` pins the last bar so the numbers are the same on every run.
const day = 86_400_000;
const end = Date.UTC(2026, 10, 24);
const listeners = [
  ['did:plc:fixturefan', 'fan.test', 'Angel 💜💗', 'https://panel-fixture.invalid/avatar.jpg'],
  ['did:plc:fixturedj', 'dj.test', 'a person with a very long display name who likes everything', null],
  ['did:plc:fixturegoose', 'goose.test', 'business goose', null],
  ['did:plc:fixturequiet', 'handle.invalid', '', null]
];

function people(range, tracks, artist) {
  const hours = range === 'week' || range === 'month' ? 24 : 168;
  const count = range === 'week' ? 7 : range === 'month' ? 30 : range === 'year' ? 53 : 20;
  const mine = artist ? tracks.filter(track => track.artist.did === artist) : tracks;
  const uri = index => mine[index % mine.length].record.uri;
  const playlists = ['at://did:plc:fixturedj/fm.plyr.list/late', 'at://did:plc:fixturefan/fm.plyr.list/faves'];
  const series = Array.from({ length: count }, (_, i) => {
    const busy = i === count - 2 ? 24 : i % 5 === 0 ? 4 : i % 3;
    const adds = i === count - 2 ? 5 : i % 7 === 0 ? 2 : 0;
    return {
      start: new Date(end - (count - i) * hours * 3_600_000).toISOString(), likes: busy, adds, top: busy + adds >= 4 ? uri(i) : null,
      people: busy + adds ? [
        { did: listeners[0][0], likes: Math.max(0, busy - 1), adds: 0, liked: [uri(i), uri(i + 1), uri(i + 2)].slice(0, Math.max(0, busy - 1)), added: [], lists: [] },
        ...(adds ? [{ did: listeners[1][0], likes: 1, adds, liked: [uri(i + 3)], added: [uri(i), uri(i + 4)], lists: [{ uri: playlists[0], tracks: adds - 1 }, { uri: playlists[1], tracks: 1 }] }] : [])
      ] : []
    };
  });
  const likes = series.reduce((sum, bar) => sum + bar.likes, 0);
  const added = series.reduce((sum, bar) => sum + bar.adds, 0);
  const info = Object.fromEntries(mine.map(track => [track.record.uri, { title: track.metadata.title, artist: track.artist.profile.display_name, did: track.artist.did, image: track.media.artwork.url }]));
  return {
    object: 'stats_people', range, bucket_hours: hours, start: series[0].start, end: new Date(end).toISOString(),
    likes, likers: 3, added, adders: 2, lists: 2, new_playlists: 1, series,
    tracks: mine.slice(0, 6).map((track, i) => ({ uri: track.record.uri, likes: 12 - i * 2, likers: listeners.slice(0, 3 - (i % 3)).map(entry => entry[0]) })),
    added_tracks: mine.slice(0, 3).map((track, i) => ({ uri: track.record.uri, lists: 2 - (i ? 1 : 0), list_uris: playlists.slice(0, 2 - (i ? 1 : 0)) })),
    people: listeners.map(([did], i) => ({ did, likes: 30 - i * 9, adds: i === 1 ? added : 0, liked: mine.slice(i, i + 5).map(track => track.record.uri), made: i === 1 ? [playlists[0]] : [] })),
    playlists: [{ uri: playlists[1], did: listeners[0][0], name: 'faves for the porch', created: new Date(end - 2 * day).toISOString(), tracks: 3, cover: mine[0].record.uri }],
    list_names: { [playlists[0]]: 'late night', [playlists[1]]: 'faves for the porch' },
    profiles: Object.fromEntries(listeners.map(([did, handle, name, avatar]) => [did, { handle, display_name: name || null, avatar }])),
    track_info: info
  };
}

module.exports = { people };
