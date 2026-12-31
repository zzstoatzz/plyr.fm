import XCTest

/// Uses the signed-out app the way a person would. Every step leaves a screenshot and a line starting with "TRY".
final class TryTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "fm.plyr")
  let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  var step = 0
  let began = Date()

  override func setUp() {
    continueAfterFailure = true
    executionTimeAllowance = 2400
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

  func button(_ start: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH[c] %@", start)).firstMatch }
  var mini: XCUIElement { button("Open now playing") }
  var close: XCUIElement { app.buttons["Close"].firstMatch }
  func tab(_ word: String) -> XCUIElement { app.segmentedControls.buttons[word].firstMatch }

  func launch() {
    app.launch()
    _ = app.segmentedControls.firstMatch.waitForExistence(timeout: 40)
    sleep(3)
  }

  func play() {
    if mini.waitForExistence(timeout: 3) { return }
    let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Play ' AND label != 'Play'")).firstMatch
    if !row.waitForExistence(timeout: 30) { shot("nothing-to-play"); say(app.debugDescription) }
    row.tap()
    check(mini.waitForExistence(timeout: 20), "a tap on play brings up the player")
  }

  func openPlayer() {
    mini.tap()
    check(close.waitForExistence(timeout: 10), "now playing opens")
    sleep(2)
  }

  /// Taps where the tabs are, and says whether the open tab changed.
  func tabsAnswer(_ words: String) {
    var answers: [String] = []
    for word in ["library", "home"] {
      let one = tab(word)
      guard one.waitForExistence(timeout: 5) else { answers.append("\(word): no such tab"); continue }
      let frame = one.frame
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.midY)).tap()
      sleep(2)
      answers.append("\(word): \(tab(word).isSelected)")
      shot("tab-\(word)")
    }
    check(answers == ["library: true", "home: true"], "\(words): tabs answer (\(answers.joined(separator: ", ")))")
  }

  func visit(_ path: String) {
    XCUIDevice.shared.system.open(URL(string: "fm.plyr.next://\(path)")!)
    let open = springboard.buttons["Open"].firstMatch
    if open.waitForExistence(timeout: 5) { open.tap() }
    sleep(2)
  }

  func shareSheetUp() -> Bool { app.otherElements["ActivityListView"].waitForExistence(timeout: 8) || app.navigationBars["UIActivityContentView"].waitForExistence(timeout: 2) }

  func closeShareSheet() {
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
    sleep(2)
    if app.otherElements["ActivityListView"].exists {
      let x = app.otherElements["ActivityListView"].buttons["Close"].firstMatch
      if x.exists { x.tap() } else { app.swipeDown(velocity: .fast) }
      sleep(2)
    }
  }

  func says(_ words: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", words)).firstMatch }

  func pick(_ opener: String, _ kind: String) {
    let open = button(opener)
    check(open.waitForExistence(timeout: 20), "\(opener) is there")
    if !open.exists { shot("no-\(opener)"); say(app.debugDescription); return }
    open.tap()
    let choice = app.alerts.buttons[kind].firstMatch
    check(choice.waitForExistence(timeout: 10), "the pretend picker opens")
    choice.tap()
    sleep(4)
  }

  func find(_ thing: XCUIElement) {
    for _ in 0..<10 where !(thing.exists && thing.isHittable) { app.swipeUp(velocity: .slow) }
    sleep(1)
  }

  /// The form's own upload button: the upload tab carries the same word.
  var send: XCUIElement {
    let all = app.buttons.matching(NSPredicate(format: "label ==[c] 'upload'")).allElementsBoundByIndex
    return all.first { $0.frame.width > 90 && !$0.frame.isEmpty && $0.frame.minY != tab("home").frame.minY } ?? button("who can listen")
  }
  func up() {
    for _ in 0..<12 where !(send.exists && send.label.lowercased() == "upload" && send.isHittable && send.frame.maxY < tab("home").frame.minY - 10) { app.swipeUp(velocity: .slow) }
    sleep(1); check(send.isEnabled, "upload is on")
    for word in ["first", "second", "third"] {
      say("upload button at \(send.frame), tabs at \(tab("home").frame)"); shot("\(word)-press")
      let at = send.frame
      app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at.midX, dy: at.midY)).tap()
      sleep(3); shot("\(word)-press-after")
      if !(button("who can listen").exists) { say("PASS the \(word) press sent it"); return }
      say("the \(word) press did nothing"); app.swipeUp(velocity: .slow); sleep(2)
    }
    check(false, "upload answers a press")
  }

  let held = "too big for your account, so plyr.fm will hold this one for you."

  func test01Big() {
    launch(); visit("upload"); shot("upload")
    pick("Choose audio", "big"); shot("big-picked")
    check(says(held).exists, "a big file says plyr.fm holds it")
    let closed = app.descendants(matching: .any)["anyone signed in"].firstMatch
    find(closed); closed.tap(); sleep(2)
    app.swipeUp(velocity: .slow); sleep(1)
    let refusal = says("closed tracks can be up to 100 MB for now.")
    check(refusal.waitForExistence(timeout: 5), "a big closed track is refused"); find(refusal); shot("big-closed")
    check(!send.isEnabled, "upload is off for it")
    let everyone = app.descendants(matching: .any)["everyone"].firstMatch
    for _ in 0..<6 where !everyone.isHittable { app.swipeDown(velocity: .slow) }
    everyone.tap(); sleep(2)
    check(!refusal.exists, "open again, the refusal goes")
    up(); sleep(15); app.swipeDown(velocity: .fast); app.swipeDown(velocity: .fast); sleep(1); shot("big-sent")
  }

  func test02Small() {
    launch(); visit("upload")
    pick("Choose audio", "small"); shot("small-picked")
    check(!says(held).exists, "a small file says nothing")
    up(); sleep(8); app.swipeDown(velocity: .fast); sleep(1); shot("small-sent")
  }

  func test03Refused() {
    launch(); visit("upload")
    pick("Choose audio", "refused")
    up(); sleep(10); app.swipeDown(velocity: .fast); sleep(1); shot("refused-sent")
  }

  func test04Album() {
    launch(); visit("create-album"); shot("album")
    pick("Choose files", "both"); shot("both-picked")
    let words = says("files over 100 MB are too big for your account, so plyr.fm will hold those for you.")
    check(words.waitForExistence(timeout: 5), "the album says so"); find(words); shot("album-note")
    let name = app.textFields["Album name"].firstMatch
    for _ in 0..<8 where !(name.exists && name.isHittable) { app.swipeDown(velocity: .slow) }
    name.tap(); sleep(2)
    let tip = app.buttons["Continue"].firstMatch
    if tip.exists { tip.tap(); sleep(1) }
    app.typeText("two sizes\n"); sleep(2)
    let go = button("Upload album"); find(go)
    check(go.isEnabled, "the album can go up"); go.tap(); sleep(15); shot("album-sent")
  }
}
