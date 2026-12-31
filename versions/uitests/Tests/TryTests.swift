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

  func button(_ start: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch }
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

  func says(_ words: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }

  let chip = "4 versions"
  func row(_ word: String, _ n: Int) -> XCUIElement { app.buttons["\(word) version \(n)"].firstMatch }
  func gone(_ thing: XCUIElement, _ seconds: Double = 8) -> Bool { thing.waitForNonExistence(timeout: seconds) }
  var title: XCUIElement { app.textFields["Title"].firstMatch }

  func openEditor() {
    launch(); visit("edit-track/trk_YXQ6Ly9kaWQ6cGxjOnByZXRlbmRwcmV0ZW5kcHJldGVuZDIyL2ZtLnBseXIudHJhY2svM212ZXJzaW9uczIyMg")
    let there = app.buttons[chip].firstMatch.waitForExistence(timeout: 40)
    check(there, "the edit form lists 4 versions"); shot("editor")
    if !there { say(app.debugDescription) }
  }
  func openVersions(_ words: String) {
    app.buttons[chip].firstMatch.tap()
    check(row("Play", 2).waitForExistence(timeout: 8), "\(words): the sheet opens"); sleep(1)
  }
  func type(_ words: String) {
    title.tap(); title.typeText(words); sleep(1)
    check((title.value as? String ?? "").contains(words), "the title takes typing: \(title.value ?? "")")
    if app.keyboards.firstMatch.exists { title.typeText("\n"); sleep(1) }
  }
  /// Leaves the form, and says whether what's under it still answers.
  func leave(_ words: String) {
    let cancel = app.buttons["Cancel"].firstMatch
    if cancel.exists { cancel.tap(); sleep(2) }
    for word in ["Discard", "discard", "Discard changes", "Leave"] where app.alerts.buttons[word].exists { app.alerts.buttons[word].tap(); sleep(2); break }
    shot("left"); check(gone(app.buttons[chip].firstMatch), "\(words): the form closes")
    tabsAnswer(words)
  }

  func test01PlayAndRestore() {
    openEditor(); type(" typed")
    openVersions("first"); shot("versions")
    row("Play", 2).tap()
    check(row("Pause", 2).waitForExistence(timeout: 20), "version 2 plays"); sleep(4); shot("playing")
    check(row("Pause", 2).exists, "and is still playing 4 s later")
    row("Play", 4).tap()
    check(row("Pause", 4).waitForExistence(timeout: 20), "version 4 plays instead"); sleep(2)
    check(row("Play", 2).exists, "and version 2 stopped")
    row("Restore", 2).tap()
    let back = says("version 2 is back.")
    check(back.waitForExistence(timeout: 10), "a message says version 2 is back"); shot("back")
    check(back.isHittable, "the message is on top")
    check(gone(row("Restore", 1)), "the sheet closes")
    check(says("13:51").exists, "the form shows version 2's length")
    check((title.value as? String ?? "").contains("typed"), "what was typed is still there")
    sleep(6); type(" again")
    openVersions("after a restore"); check(!row("Restore", 2).exists && row("Restore", 4).exists, "version 2 is the one now"); shot("now-2")
    app.buttons["Close"].firstMatch.tap(); check(gone(row("Play", 2)), "x closes the sheet")
    leave("after a restore")
  }

  func test02OpenAndClose() {
    openEditor()
    for n in 1...3 {
      openVersions("time \(n)"); row("Play", 2).tap(); sleep(2)
      if n == 2 { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap() } else { app.buttons["Close"].firstMatch.tap() }
      check(gone(row("Play", 1)), "time \(n): closed while playing")
    }
    type(" fine"); leave("after opening three times")
  }

  func test03RefusedThenUploaded() {
    openEditor(); type(" kept"); openVersions("first")
    row("Restore", 3).tap()
    check(says("accept that. try again.").waitForExistence(timeout: 10), "a refusal says so in the sheet"); shot("refused")
    check(row("Restore", 1).isEnabled, "and another can be picked")
    row("Restore", 1).tap()
    check(says("putting version 1 back").waitForExistence(timeout: 40), "version 1 downloads and goes up again"); shot("going-back")
    check(gone(row("Restore", 3)), "the sheet closes"); sleep(12); shot("after-upload")
    openVersions("after the upload"); check(!row("Restore", 1).exists && row("Restore", 2).exists, "version 1 is the one now"); shot("now-1")
    app.buttons["Close"].firstMatch.tap(); sleep(2)
    app.buttons["Save"].firstMatch.tap(); sleep(5); shot("saved")
    check(gone(app.buttons[chip].firstMatch), "the form saves and closes"); tabsAnswer("after saving")
  }

  func test04Look() {
    openEditor(); openVersions("large"); shot("versions"); app.swipeUp(velocity: .slow); sleep(1); shot("versions-end")
    row("Restore", 1).tap(); check(says("putting version 1 back").waitForExistence(timeout: 40), "the last one can be reached and restored"); shot("back")
    check(gone(row("Restore", 2)), "the sheet closes"); leave("large")
  }
}
