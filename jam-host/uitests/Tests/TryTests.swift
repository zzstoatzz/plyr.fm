import XCTest

/// The phone's own hands: a script on this machine says what to press, and when to lock it or put the app away.
final class TryTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "fm.plyr")

  func ask(_ path: String) -> String {
    let done = DispatchSemaphore(value: 0)
    var said = ""
    var request = URLRequest(url: URL(string: "http://localhost:5299\(path)")!)
    request.timeoutInterval = 5
    URLSession.shared.dataTask(with: request) { data, _, _ in said = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""; done.signal() }.resume()
    done.wait()
    return said
  }

  func test70Hands() {
    continueAfterFailure = true
    executionTimeAllowance = 1800
    app.launch()
    let began = Date()
    while Date().timeIntervalSince(began) < 1700 {
      let said = ask("/device")
      let word = said.split(separator: ":", maxSplits: 1).map(String.init)
      var how = "ok"
      switch word.first ?? "" {
      case "end": return
      case "home": XCUIDevice.shared.press(.home)
      case "lock": XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
      case "unlock":
        XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton")); sleep(1)
        XCUIDevice.shared.press(.home); sleep(1); app.activate()
      case "open": app.activate()
      case "tap":
        let button = app.buttons.matching(NSPredicate(format: "label == %@", word[1])).allElementsBoundByIndex.first { $0.isHittable }
        if let button { button.tap() } else { how = "no button \(word[1])" }
      default: usleep(300_000); continue
      }
      _ = ask("/device?did=" + "\(said) \(how)".addingPercentEncoding(withAllowedCharacters: .alphanumerics)!)
    }
  }
}
