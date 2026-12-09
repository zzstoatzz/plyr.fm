import Expo
import Intents
import UIKit

extension ExpoAppDelegate {
  @objc(application:handlerForIntent:)
  public func plyrSiriHandler(_ application: UIApplication, handlerFor intent: INIntent) -> Any? {
    intent is INPlayMediaIntent ? PlayMediaHandler() : nil
  }

  /// Siri's `.handleInApp`: start playing here, in the background.
  @objc(application:handleIntent:completionHandler:)
  public func plyrSiriHandle(_ application: UIApplication, handle intent: INIntent, completionHandler: @escaping (INIntentResponse) -> Void) {
    guard let intent = intent as? INPlayMediaIntent, let item = intent.mediaItems?.first else {
      completionHandler(INPlayMediaIntentResponse(code: .failure, userActivity: nil))
      return
    }
    Task { @MainActor in
      let failure = await SiriRequests.shared.play(item)
      completionHandler(INPlayMediaIntentResponse(code: failure == nil ? .success : .failure, userActivity: nil))
    }
  }
}
