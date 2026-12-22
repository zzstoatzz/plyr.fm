import AVFoundation
import Foundation
import Intents

/// Siri's play requests on their way to the player in JS. A request waits here until JS
/// takes it; JS reports back through `finish`, which answers Siri.
@MainActor
final class SiriRequests {
  static let shared = SiriRequests()

  /// set while JS is running; a request it misses waits in `pending` until JS asks for it
  private(set) var deliver: ((String) -> Void)?
  private var owner: ObjectIdentifier?

  func attach(_ module: AnyObject, deliver: @escaping (String) -> Void) {
    owner = ObjectIdentifier(module)
    self.deliver = deliver
  }

  func detach(_ module: AnyObject) {
    guard owner == ObjectIdentifier(module) else { return }
    owner = nil
    deliver = nil
  }
  private(set) var pending: (id: String, json: String)?
  private var waiting: [String: CheckedContinuation<String?, Never>] = [:]

  /// Hands the request to JS and waits for its answer: nil when it plays, or what went wrong.
  func play(_ item: INMediaItem) async -> String? {
    let id = UUID().uuidString
    let json = Self.json(id: id, item: item)
    pending = (id, json)
    return await withCheckedContinuation { continuation in
      waiting[id] = continuation
      deliver?(json)
      Task { @MainActor in
        try? await Task.sleep(nanoseconds: 8_000_000_000)
        self.finish(id, failure: "plyr.fm took too long to start")
      }
    }
  }

  /// Keeps the request for JS to pick up once it starts, without waiting on it.
  func hold(_ item: INMediaItem) {
    let id = UUID().uuidString
    pending = (id, Self.json(id: id, item: item))
  }

  func finish(_ id: String, failure: String?) {
    if pending?.id == id { pending = nil }
    waiting.removeValue(forKey: id)?.resume(returning: failure)
  }

  private static func json(id: String, item: INMediaItem) -> String {
    let identifier = item.identifier ?? SiriCatalog.keepPlaying
    let parts = identifier.split(separator: ":", maxSplits: 1).map(String.init)
    var body: [String: String] = ["id": id, "kind": parts.count == 2 ? parts[0] : SiriCatalog.keepPlaying]
    if parts.count == 2 { body["target"] = parts[1] }
    if let title = item.title { body["title"] = title }
    let data = (try? JSONSerialization.data(withJSONObject: body)) ?? Data("{}".utf8)
    return String(decoding: data, as: UTF8.self)
  }
}

/// Answers Siri's "play … on plyr.fm" inside the app, so no extension is needed.
final class PlayMediaHandler: NSObject, INPlayMediaIntentHandling {
  func resolveMediaItems(for intent: INPlayMediaIntent) async -> [INPlayMediaMediaItemResolutionResult] {
    guard let item = await SiriCatalog.find(intent.mediaSearch) else { return [.unsupported()] }
    return INPlayMediaMediaItemResolutionResult.successes(with: [item])
  }

  /// Already running in the app, so play here and answer once it's started. `.handleInApp` is the
  /// extension's way to hand over to the app; from the app's own handler Siri treats it as an error.
  func handle(intent: INPlayMediaIntent) async -> INPlayMediaIntentResponse {
    guard let item = intent.mediaItems?.first else { return INPlayMediaIntentResponse(code: .failure, userActivity: nil) }
    guard await SiriRequests.shared.deliver != nil else {
      // no JS yet (launched in the background): open the app, which plays the request once it starts
      await SiriRequests.shared.hold(item)
      return INPlayMediaIntentResponse(code: .continueInApp, userActivity: nil)
    }
    // the app may be in the background; claim audio now so the player can start there
    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback, mode: .default)
    try? session.setActive(true)
    let failure = await SiriRequests.shared.play(item)
    return INPlayMediaIntentResponse(code: failure == nil ? .success : .failure, userActivity: nil)
  }
}
