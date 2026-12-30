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

  func at(_ x: Double, _ y: Double) { app.coordinate(withNormalizedOffset: CGVector(dx: x, dy: y)).tap() }
  func start() { openIt(); button("start a public jam").tap(); check(text("anyone with it can join").waitForExistence(timeout: 20), "the jam is on"); sleep(4) }
  func shut() { app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'close your jam' OR label == 'Close'")).firstMatch.tap(); sleep(2) }
  var send: XCUIElement { app.buttons["send the link"].firstMatch }

  // the share sheet is drawn by another process, so its buttons are pressed by where they are
  func test70Share() {
    start()
    send.tap(); sleep(5); shot("share-sheet")
    at(0.5, 0.1); sleep(3); shot("share-closed")
    check(send.isHittable, "put away with nothing picked, the jam's sheet answers")
    send.tap(); sleep(5); at(0.165, 0.89); usleep(700_000); shot("share-copied")
    sleep(4); shot("share-copied-later")
    check(send.isHittable, "after copying there, the jam's sheet answers")
    shut(); shot("sheet-closed")
    app.buttons["Close"].firstMatch.exists ? app.buttons["Close"].firstMatch.tap() : app.swipeDown(velocity: .fast); sleep(3); shot("player-closed")
    tabsAnswer("after the share sheet")
  }

  func test71Person() {
    openIt()
    let field = app.textFields.firstMatch
    field.tap(); sleep(2)
    for letter in "plyr.fm" { field.typeText(String(letter)); usleep(400_000) }
    say("typed \(field.value ?? "nothing")"); sleep(3); shot("typed")
    check(field.value as? String == "plyr.fm", "every letter arrives")
    field.typeText("\n")
    check(text("send it to").waitForExistence(timeout: 15), "an invited person's link is copied too"); sleep(1); shot("invited")
    say(app.debugDescription)
  }

  func test72Later() {
    start(); shut(); shot("sheet-closed")
    app.buttons["Open jam"].firstMatch.tap(); sleep(4); shot("page")
    app.buttons["invite someone"].firstMatch.tap(); sleep(3); shot("invite-later")
    app.buttons["make it invite only"].firstMatch.tap(); sleep(5); shot("invite-only")
    app.buttons["let anyone with the link join"].firstMatch.tap()
    check(text("link copied").waitForExistence(timeout: 3), "letting anyone in copies it too"); sleep(3); shot("open-again")
    shut(); shot("page-again"); tabsAnswer("after all of it")
  }
}
