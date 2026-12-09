import Foundation
import Intents

/// Finds what someone asked Siri for in the plyr.fm catalog, the way the search tab does,
/// leaving out accounts the listener blocked. Runs natively so Siri gets an answer before JS is up.
enum SiriCatalog {
  struct Hit: Decodable {
    struct Owner: Decodable { let did: String; let handle: String; let display_name: String }
    let type: String
    let id: String
    let title: String
    let owner: Owner
  }
  private struct Page: Decodable { let data: [Hit] }

  static let keepPlaying = "keep-playing"

  static func item(for hit: Hit) -> INMediaItem {
    let artist = hit.owner.display_name.isEmpty ? hit.owner.handle : hit.owner.display_name
    switch hit.type {
    case "artist": return INMediaItem(identifier: "artist:\(hit.owner.did)", title: artist, type: .artist, artwork: nil, artist: artist)
    case "album": return INMediaItem(identifier: "album:\(hit.id)", title: hit.title, type: .album, artwork: nil, artist: artist)
    case "playlist": return INMediaItem(identifier: "playlist:\(hit.id)", title: hit.title, type: .playlist, artwork: nil, artist: artist)
    default: return INMediaItem(identifier: "track:\(hit.id)", title: hit.title, type: .song, artwork: nil, artist: artist)
    }
  }

  static func keepPlayingItem() -> INMediaItem {
    INMediaItem(identifier: keepPlaying, title: "keep playing", type: .music, artwork: nil)
  }

  /// The best match for the request, or nil when nothing on plyr.fm fits.
  static func find(_ search: INMediaSearch?) async -> INMediaItem? {
    guard let search, search.reference != .currentlyPlaying,
          let spoken = [search.mediaName, search.albumName, search.artistName].compactMap({ clean($0) }).first else {
      return keepPlayingItem()
    }
    var name = spoken
    var artistName = clean(search.artistName)
    // Siri often hands over the whole phrase as the name: "X by Y"
    if artistName == nil, let split = name.range(of: " by ", options: [.caseInsensitive, .backwards]) {
      let title = clean(String(name[..<split.lowerBound])), artist = clean(String(name[split.upperBound...]))
      if let title, let artist { name = title; artistName = artist }
    }
    let wanted: String?
    switch search.mediaType {
    case .song: wanted = "track"
    case .album: wanted = "album"
    case .artist: wanted = "artist"
    case .playlist: wanted = "playlist"
    default: wanted = search.mediaName == nil && search.albumName == nil && artistName != nil ? "artist" : nil
    }
    var hits = await query(name, type: wanted)
    if hits.isEmpty, wanted != nil { hits = await query(name, type: nil) }
    // "X by Y": prefer X from the artist they named
    if let artistName, wanted != "artist" {
      let target = fold(artistName)
      let theirs = hits.filter { fold($0.owner.display_name).contains(target) || fold($0.owner.handle).contains(target) }
      if !theirs.isEmpty { hits = theirs }
    }
    // the search also matches handles and parts of names; a title said in full wins
    let said = fold(name)
    let ranked = hits.enumerated().sorted { a, b in
      let left = rank(a.element, said), right = rank(b.element, said)
      if left != right { return left > right }
      // a name that fits several kinds of thing means the track, then the release it's on
      let order = ["track", "album", "playlist", "artist"]
      let leftKind = order.firstIndex(of: a.element.type) ?? 4, rightKind = order.firstIndex(of: b.element.type) ?? 4
      return wanted == nil && leftKind != rightKind ? leftKind < rightKind : a.offset < b.offset
    }
    return ranked.first.map { item(for: $0.element) }
  }

  private static func rank(_ hit: Hit, _ said: String) -> Int {
    let title = fold(hit.type == "artist" ? (hit.owner.display_name.isEmpty ? hit.owner.handle : hit.owner.display_name) : hit.title)
    return title == said ? 2 : title.hasPrefix(said) ? 1 : 0
  }

  private static func clean(_ value: String?) -> String? {
    guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
    return value
  }

  private static func fold(_ value: String) -> String {
    value.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).filter { $0.isLetter || $0.isNumber }
  }

  private static func query(_ q: String, type: String?) async -> [Hit] {
    let defaults = UserDefaults.standard
    let api = defaults.string(forKey: "fm.plyr.siri.api") ?? "https://api.next.plyr.fm"
    let blocked = Set(defaults.stringArray(forKey: "fm.plyr.siri.blocked") ?? [])
    guard var url = URLComponents(string: "\(api)/xrpc/fm.plyr.unspecced.search") else { return [] }
    url.queryItems = [URLQueryItem(name: "q", value: String(q.prefix(100))), URLQueryItem(name: "limit", value: "10")]
    if let type { url.queryItems?.append(URLQueryItem(name: "types", value: type)) }
    guard let target = url.url else { return [] }
    var request = URLRequest(url: target, timeoutInterval: 6)
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    guard let (data, response) = try? await URLSession.shared.data(for: request),
          (response as? HTTPURLResponse)?.statusCode == 200,
          let page = try? JSONDecoder().decode(Page.self, from: data) else { return [] }
    return page.data.filter { !blocked.contains($0.owner.did) }
  }
}
