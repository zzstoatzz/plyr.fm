import ExpoModulesCore
import UIKit

/// Holding the last item in the app's UITabBar emits `onHold` and keeps the tab from switching on lift.
/// react-native-screens' native tabs expose taps only, so the recognizer goes on the bar itself.
public class TabHoldModule: Module {
  private let watcher = TabHoldWatcher()

  public func definition() -> ModuleDefinition {
    Name("TabHold")
    Events("onHold")

    OnCreate {
      self.watcher.onHold = { [weak self] in self?.sendEvent("onHold") }
    }

    /// Finds the tab bar and adds the recognizer once; safe to call again after the bar is rebuilt.
    AsyncFunction("attach") { () -> Bool in
      return self.watcher.attach()
    }.runOnQueue(.main)

    AsyncFunction("detach") {
      self.watcher.detach()
    }.runOnQueue(.main)
  }
}

final class TabHoldWatcher: NSObject, UIGestureRecognizerDelegate {
  var onHold: (() -> Void)?

  func attach() -> Bool {
    guard let bar = Self.findTabBar() else { return false }
    if bar.gestureRecognizers?.contains(where: { $0.delegate === self }) == true { return true }
    let hold = UILongPressGestureRecognizer(target: self, action: #selector(held(_:)))
    hold.minimumPressDuration = 0.45
    hold.delegate = self
    bar.addGestureRecognizer(hold)
    return true
  }

  func detach() {
    guard let bar = Self.findTabBar() else { return }
    for recognizer in bar.gestureRecognizers ?? [] where recognizer.delegate === self {
      bar.removeGestureRecognizer(recognizer)
    }
  }

  @objc private func held(_ gesture: UILongPressGestureRecognizer) {
    guard gesture.state == .began, let bar = gesture.view as? UITabBar else { return }
    let items = bar.items ?? []
    guard !items.isEmpty else { return }
    let point = gesture.location(in: bar)
    guard Self.itemIndex(in: bar, items: items, at: point) == items.count - 1 else { return }
    Self.cancelOtherGestures(in: bar, except: gesture)
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    onHold?()
  }

  func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    true
  }

  /// The bar selects a tab when its own press gesture ends; toggling those recognizers off cancels
  /// the press, so letting go after a hold leaves the current tab in place.
  private static func cancelOtherGestures(in view: UIView, except hold: UIGestureRecognizer) {
    for recognizer in view.gestureRecognizers ?? [] where recognizer !== hold && recognizer.isEnabled {
      recognizer.isEnabled = false
      recognizer.isEnabled = true
    }
    for subview in view.subviews { cancelOtherGestures(in: subview, except: hold) }
  }

  /// Item views aren't public; match the held point against them when UIKit exposes them,
  /// otherwise split the bar's item area evenly.
  private static func itemIndex(in bar: UITabBar, items: [UITabBarItem], at point: CGPoint) -> Int {
    var frames: [CGRect] = []
    for item in items {
      guard item.responds(to: NSSelectorFromString("view")), let view = item.value(forKey: "view") as? UIView else { break }
      frames.append(view.convert(view.bounds, to: bar))
    }
    if frames.count == items.count {
      if let hit = frames.firstIndex(where: { $0.insetBy(dx: -4, dy: -8).contains(point) }) { return hit }
      let nearest = frames.enumerated().min { abs($0.element.midX - point.x) < abs($1.element.midX - point.x) }
      if let nearest { return nearest.offset }
    }
    let area = frames.isEmpty ? bar.bounds : frames.reduce(frames[0]) { $0.union($1) }
    let slot = area.width / CGFloat(items.count)
    return max(0, min(items.count - 1, Int((point.x - area.minX) / max(slot, 1))))
  }

  private static func findTabBar() -> UITabBar? {
    let windows = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
    for window in windows.sorted(by: { $0.isKeyWindow && !$1.isKeyWindow }) {
      if let controller = findTabController(window.rootViewController) { return controller.tabBar }
    }
    return nil
  }

  private static func findTabController(_ controller: UIViewController?) -> UITabBarController? {
    guard let controller else { return nil }
    if let tabs = controller as? UITabBarController { return tabs }
    for child in controller.children {
      if let found = findTabController(child) { return found }
    }
    return findTabController(controller.presentedViewController)
  }
}
