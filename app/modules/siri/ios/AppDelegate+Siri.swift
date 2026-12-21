import Expo
import Intents
import UIKit

extension ExpoAppDelegate {
  @objc(application:handlerForIntent:)
  public func plyrSiriHandler(_ application: UIApplication, handlerFor intent: INIntent) -> Any? {
    intent is INPlayMediaIntent ? PlayMediaHandler() : nil
  }
}
