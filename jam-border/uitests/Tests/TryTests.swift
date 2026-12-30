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

  func track() {
    launch()
    visit("track/trk_gfrmhdmjvxn2sjedzboeudef.3n3penheadk2i")
    let start = app.buttons["Play"].firstMatch
    check(start.waitForExistence(timeout: 20), "the track page has play")
    start.tap()
    check(mini.waitForExistence(timeout: 20), "the player shows")
  }

  func look(_ knobs: String, _ words: String) {
    XCUIDevice.shared.system.open(URL(string: "fm.plyr.next://?knobs=\(knobs)")!)
    let open = springboard.buttons["Open"].firstMatch
    if open.waitForExistence(timeout: 3) { open.tap() }
    sleep(2)
    shot(words)
  }

  func test01Looks() {
    launch(); check(mini.waitForExistence(timeout: 20), "the player shows")
    for at in [0, 1, 2, 3, 4, 5, 6, 7, 8] { look("border.\(at)_accent.ff3b30", "look-\(at)") }
    for at in [0, 2, 4] { look("border.\(at)_accent.ff3b30_tuck.0.5", "half-\(at)"); look("border.\(at)_accent.ff3b30_tuck.1", "disc-\(at)") }
  }

  func test02Press() {
    launch(); check(mini.waitForExistence(timeout: 20), "the player shows")
    for at in [0, 2, 4] {
      look("border.\(at)_accent.ff3b30_tuck.0", "before-press-\(at)")
      let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: mini.frame.midX, dy: mini.frame.midY))
      middle.press(forDuration: 1.2, thenDragTo: middle.withOffset(CGVector(dx: 0, dy: -90)), withVelocity: .slow, thenHoldForDuration: 1)
      sleep(1)
    }
  }
}
