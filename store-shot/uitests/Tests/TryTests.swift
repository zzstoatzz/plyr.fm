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

  func test01Atlas() { track(); visit("atlas"); sleep(20); shot("atlas") }

  func test02Artist() { track(); visit("u/eurocity.band"); sleep(8); shot("artist") }

  func test03NowPlaying() {
    track()
    mini.tap(); sleep(3)
    let got = app.buttons["got it"].firstMatch
    if got.waitForExistence(timeout: 5) { got.tap(); sleep(2) }
    close.tap(); sleep(2); mini.tap(); sleep(3); shot("now-playing")
    sleep(88); for at in 1...8 { shot("now-playing-\(at)"); sleep(3) }
  }

  func test04Jam() {
    launch()
    visit("jam/did:plc:host~k"); sleep(5)
    for at in 1...8 { shot("jam-\(at)"); sleep(1) }
  }
}
