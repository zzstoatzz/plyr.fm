import ExpoModulesCore
import Intents

/// Debug builds only: `fm.plyr.next://siri-check?name=…&type=song|album|artist|playlist&artist=…` runs a request
/// through the same handler Siri uses, since the simulator has no Siri to ask.
public class SiriCheckSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
    #if DEBUG
    guard url.host == "siri-check", let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return false }
    let value = { (name: String) in query.first { $0.name == name }?.value }
    let types: [String: INMediaItemType] = ["song": .song, "album": .album, "artist": .artist, "playlist": .playlist]
    let search = INMediaSearch(mediaType: types[value("type") ?? ""] ?? .unknown, sortOrder: .unknown, mediaName: value("name"),
                               artistName: value("artist"), albumName: nil, genreNames: nil, moodNames: nil, releaseDate: nil, reference: .unknown, mediaIdentifier: nil)
    Task { @MainActor in
      let handler = PlayMediaHandler()
      let resolved = await handler.resolveMediaItems(for: INPlayMediaIntent(mediaItems: nil, mediaContainer: nil, playShuffled: nil, playbackRepeatMode: .unknown, resumePlayback: nil, playbackQueueLocation: .unknown, playbackSpeed: nil, mediaSearch: search))
      let item = resolved.first?.resolvedValue
      NSLog("[siri-check] resolved %@ (%@)", item?.identifier ?? "nothing", item?.title ?? "")
      guard let item else { return }
      let intent = INPlayMediaIntent(mediaItems: [item], mediaContainer: nil, playShuffled: nil, playbackRepeatMode: .unknown, resumePlayback: nil, playbackQueueLocation: .unknown, playbackSpeed: nil, mediaSearch: search)
      let response = await handler.handle(intent: intent)
      NSLog("[siri-check] handle answered %ld", response.code.rawValue)
      guard response.code == .handleInApp else { return }
      let failure = await SiriRequests.shared.play(item)
      NSLog("[siri-check] played: %@", failure ?? "ok")
    }
    return true
    #else
    return false
    #endif
  }
}
