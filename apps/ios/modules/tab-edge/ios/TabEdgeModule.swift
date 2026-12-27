import ExpoModulesCore
import UIKit

public class TabEdgeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("TabEdge")

    View(TabEdgeView.self) {
      Events("onScrolledAway")

      /// Changes with the page, so the view looks for the page's list again.
      Prop("page") { (view: TabEdgeView, page: String) in view.setPage(page) }
      /// How much of the page the bar covers, above the home indicator.
      Prop("covers") { (view: TabEdgeView, covers: Double) in view.setCovers(CGFloat(covers)) }
      /// How far the tabs themselves reach up from the bottom of the screen.
      Prop("tabs") { (view: TabEdgeView, tabs: Double) in view.setTabs(CGFloat(tabs)) }

      AsyncFunction("scrollToTop") { (view: TabEdgeView) in view.scrollToTop() }.runOnQueue(.main)
    }
  }
}

/// Holds our own tab bar over a hidden UITabBar. The page's list blurs and fades under whatever this view contains,
/// the way it does under Apple's bars, and the page keeps the room Apple's bar would have given it.
final class TabEdgeView: ExpoView {
  let onScrolledAway = EventDispatcher()

  private var page: String?
  private var covers: CGFloat = 0
  private var tabs: CGFloat = 0
  /// UIKit shapes the blur from labels, images, controls and glass. The icons are plain drawn views, so an empty label stands in for them.
  private let stand = UILabel()
  private weak var list: UIScrollView?
  private var watching: NSKeyValueObservation?
  private var search: DispatchWorkItem?
  private var edge: Any?
  private var away = false
  private var turnedAt: CGFloat = 0
  private var lastY: CGFloat = 0

  func setPage(_ next: String) {
    guard next != page else { return }
    page = next
    look()
  }

  func setCovers(_ next: CGFloat) {
    guard next != covers else { return }
    covers = next
    makeRoom()
  }

  func setTabs(_ next: CGFloat) {
    guard next != tabs else { return }
    tabs = next
    setNeedsLayout()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    if stand.superview == nil {
      stand.text = " "
      stand.isUserInteractionEnabled = false
      stand.isAccessibilityElement = false
      addSubview(stand)
    }
    stand.frame = CGRect(x: 0, y: bounds.height - tabs, width: bounds.width, height: tabs)
  }

  func scrollToTop() {
    guard let list else { return }
    list.setContentOffset(CGPoint(x: list.contentOffset.x, y: -list.adjustedContentInset.top), animated: true)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      search?.cancel()
      watching = nil
      list = nil
    } else {
      look()
    }
  }

  /// A page mounts its list some time after the route changes, so look a few times.
  private func look(_ waits: [Double] = [0, 0.1, 0.25, 0.5, 1, 2]) {
    search?.cancel()
    guard window != nil, let wait = waits.first else { return }
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.makeRoom()
      self.follow(self.pageList())
      self.look(Array(waits.dropFirst()))
    }
    search = work
    DispatchQueue.main.asyncAfter(deadline: .now() + wait, execute: work)
  }

  private func makeRoom() {
    for controller in tabController()?.viewControllers ?? [] where controller.additionalSafeAreaInsets.bottom != covers {
      controller.additionalSafeAreaInsets.bottom = covers
    }
  }

  private func follow(_ next: UIScrollView?) {
    guard next !== list || (next == nil && away) else { return }
    list = next
    watching = nil
    setAway(false)
    if #available(iOS 26.0, *) {
      let interaction = edge as? UIScrollEdgeElementContainerInteraction ?? {
        let made = UIScrollEdgeElementContainerInteraction()
        made.edge = .bottom
        addInteraction(made)
        edge = made
        return made
      }()
      interaction.scrollView = next
      next?.bottomEdgeEffect.style = .soft
    }
    guard let next else { return }
    lastY = next.contentOffset.y
    turnedAt = lastY
    watching = next.observe(\.contentOffset) { [weak self] list, _ in self?.scrolled(list) }
  }

  private func scrolled(_ list: UIScrollView) {
    let y = list.contentOffset.y
    defer { lastY = y }
    let fromTop = y + list.adjustedContentInset.top
    if fromTop < 24 { turnedAt = y; setAway(false); return }
    // the bounce past the end isn't the person scrolling back up
    let end = list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height
    guard list.isTracking || list.isDecelerating, y < end else { turnedAt = y; return }
    if (y > lastY) != (lastY > turnedAt) { turnedAt = lastY }
    if y - turnedAt > 16 { setAway(true) } else if turnedAt - y > 16 { setAway(false) }
  }

  private func setAway(_ next: Bool) {
    guard next != away else { return }
    away = next
    onScrolledAway(["away": next])
  }

  /// The open tab's list: the biggest scroll view on screen that isn't a sideways shelf.
  private func pageList() -> UIScrollView? {
    guard let root = tabController()?.selectedViewController?.view, let window else { return nil }
    var best: UIScrollView?
    var bestArea: CGFloat = 0
    var queue: [UIView] = [root]
    while !queue.isEmpty {
      let view = queue.removeFirst()
      guard !view.isHidden, view.alpha > 0.01, view.window != nil else { continue }
      if let scroll = view as? UIScrollView, scroll.bounds.width > window.bounds.width * 0.6, scroll.bounds.height > window.bounds.height * 0.4 {
        let area = scroll.bounds.width * scroll.bounds.height
        if area > bestArea { best = scroll; bestArea = area }
      }
      queue.append(contentsOf: view.subviews)
    }
    return best
  }

  private func tabController() -> UITabBarController? {
    func find(_ controller: UIViewController?) -> UITabBarController? {
      guard let controller else { return nil }
      if let tabs = controller as? UITabBarController { return tabs }
      for child in controller.children { if let found = find(child) { return found } }
      return nil
    }
    return find(window?.rootViewController)
  }
}
