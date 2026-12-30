import XCTest

/// Uses the signed-out app the way a person would. Every step leaves a screenshot and a line starting with "TRY".
final class TryTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "fm.plyr")
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var step = 0
  let began = Date()

  override func setUp() {
    continueAfterFailure = true
    executionTimeAllowance = 400
  }

  func say(_ words: String) { print("TRY \(name) \(words)") }

  func shot(_ words: String) {
    step += 1
    let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    let test = name.replacingOccurrences(of: "-[TryTests ", with: "").replacingOccurrences(of: "]", with: "")
    picture.name = "\(test)-\(String(format: "%02d", step))-\(words)"
    picture.lifetime = .keepAlways
    add(picture)
    say("shot \(step) \(words)")
  }

  func check(_ ok: Bool, _ words: String) { say("\(ok ? "PASS" : "FAIL") \(words)"); XCTAssertTrue(ok, words) }

  func button(_ start: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch }
  var mini: XCUIElement { button("Open now playing") }
  var close: XCUIElement { app.buttons["Close"].firstMatch }
  func tab(_ word: String) -> XCUIElement { app.segmentedControls.buttons[word].firstMatch }

  func launch() {
    app.launch()
    _ = app.segmentedControls.firstMatch.waitForExistence(timeout: 40)
    sleep(3)
  }

  func text(_ words: String) -> XCUIElement { app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }

  func tabsAnswer(_ words: String) {
    var answers: [String] = []
    for word in ["library", "home"] {
      let one = tab(word)
      guard one.waitForExistence(timeout: 5) else { answers.append("\(word): no such tab"); continue }
      let frame = one.frame
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.midY)).tap()
      sleep(2)
      answers.append("\(word): \(tab(word).isSelected)")
    }
    check(answers == ["library: true", "home: true"], "\(words): tabs answer (\(answers.joined(separator: ", ")))")
  }

  func visit(_ path: String) {
    XCUIDevice.shared.system.open(URL(string: "fm.plyr.next://\(path)")!)
    let open = springboard.buttons["Open"].firstMatch
    if open.waitForExistence(timeout: 5) { open.tap() }
    sleep(3)
  }

  func openIt() {
    launch()
    if !mini.waitForExistence(timeout: 3) {
      let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play ' AND label != 'Play'")).firstMatch
      _ = row.waitForExistence(timeout: 30); row.tap()
      check(mini.waitForExistence(timeout: 20), "a tap on play brings up the player")
    }
    sleep(3); mini.tap(); sleep(3)
    let hint = app.buttons["got it"].firstMatch
    if hint.exists { hint.tap(); sleep(1) }
    app.buttons["Start a jam"].firstMatch.tap(); sleep(2)
  }

  func test70Start() {
    openIt(); shot("start")
    button("start a public jam").tap()
    check(text("link copied").waitForExistence(timeout: 2), "link copied, right after the tap"); shot("starting")
    check(text("anyone with it can join").waitForExistence(timeout: 15), "then it is on"); sleep(1); shot("on")
    button("copy again").tap(); check(app.buttons["copied"].firstMatch.waitForExistence(timeout: 2), "copying again says so"); shot("copied-again")
    app.buttons["send the link"].firstMatch.tap(); sleep(3); shot("share-sheet")
    let copy = app.cells["Copy"].firstMatch.exists ? app.cells["Copy"].firstMatch : app.buttons["Copy"].firstMatch
    if copy.exists { copy.tap(); shot("share-copied"); check(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'link copied'")).count > 0, "copying in the share sheet says so") } else { say("SKIP no copy in the share sheet"); say(app.debugDescription) }
    sleep(3)
    // put the share sheet away with nothing picked: the jam's own sheet still answers
    app.buttons["send the link"].firstMatch.tap(); sleep(3)
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap(); sleep(2)
    if app.otherElements["ActivityListView"].exists { app.swipeDown(velocity: .fast); sleep(2) }
    shot("share-closed")
    app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'close your jam' OR label == 'Close'")).firstMatch.tap(); sleep(2); shot("sheet-closed")
    app.buttons["Open jam"].firstMatch.tap(); sleep(3); shot("page")
    app.buttons["invite someone"].firstMatch.tap(); sleep(2); shot("invite-later")
    app.buttons["make it invite only"].firstMatch.tap(); sleep(4); shot("invite-only")
    app.buttons["let anyone with the link join"].firstMatch.tap()
    check(text("link copied").waitForExistence(timeout: 2), "letting anyone in copies it too"); sleep(3); shot("open-again")
    app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'close your jam' OR label == 'Close'")).firstMatch.tap(); sleep(2)
    tabsAnswer("after all of it")
  }

  func test71Person() {
    openIt()
    let field = app.textFields.firstMatch
    field.tap(); field.typeText("plyr.fm"); sleep(3); shot("typed")
    field.typeText("\n")
    check(text("send it to").waitForExistence(timeout: 15), "an invited person's link is copied too"); sleep(1); shot("invited")
  }
}
