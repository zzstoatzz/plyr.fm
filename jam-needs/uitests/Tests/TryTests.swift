import XCTest

/// Walks the signed-out app and photographs it. Every step leaves a screenshot and a line starting with "TRY".
final class TryTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "fm.plyr")
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var step = 0

  override func setUp() { continueAfterFailure = true }

  func say(_ words: String) { print("TRY \(name) \(words)") }

  func shot(_ words: String) {
    step += 1
    let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    let test = name.replacingOccurrences(of: "-[TryTests ", with: "").replacingOccurrences(of: "]", with: "")
    picture.name = "\(test)-\(String(format: "%02d", step))-\(words)"
    picture.lifetime = .keepAlways
    add(picture)
  }

  func check(_ ok: Bool, _ words: String) { say("\(ok ? "PASS" : "FAIL") \(words)"); XCTAssertTrue(ok, words) }
  func button(_ start: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch }
  var mini: XCUIElement { button("Open now playing") }
  var close: XCUIElement { app.buttons["Close"].firstMatch }

  func launch() {
    app.launch()
    _ = app.segmentedControls.firstMatch.waitForExistence(timeout: 40)
    sleep(5)
  }

  func visit(_ path: String) {
    XCUIDevice.shared.system.open(URL(string: "fm.plyr.next://\(path)")!)
    let open = springboard.buttons["Open"].firstMatch
    if open.waitForExistence(timeout: 4) { open.tap() }
    sleep(5)
  }

  func press(_ words: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", words)).firstMatch }

  func test01Needs() {
    launch()
    visit("jam/did%3Aplc%3Amara~k?stage=permission")
    check(press("allow jams").waitForExistence(timeout: 15), "in a jam: allow jams"); shot("in-permission")
    app.swipeUp(); sleep(1); shot("in-permission-end")
    visit("queue"); shot("queue")
    visit("jam/did%3Aplc%3Amara~k?stage=update")
    check(press("update").waitForExistence(timeout: 15), "in a jam: update"); shot("in-update")
  }

  func test02Doors() {
    launch()
    visit("jam/did%3Aplc%3Amara~k?stage=door")
    check(press("allow jams").waitForExistence(timeout: 15), "at the door: allow jams"); check(press("just listen").exists, "at the door: just listen"); shot("door-signed-in")
    app.swipeUp(); sleep(1); shot("door-signed-in-end")
    visit("jam/did%3Aplc%3Amara~k?stage=out")
    check(press("sign in to join").waitForExistence(timeout: 15), "signed out: sign in to join"); check(!press("allow jams").exists, "signed out: no allow jams"); shot("door-signed-out")
  }
}
