import ExpoModulesCore
import UIKit

struct TabPickItem: Record, Equatable {
  @Field var label = ""
  /// Apple's symbol, and the one to show while the tab is open
  @Field var symbol = ""
  @Field var openSymbol = ""
  /// A picture to show instead of the symbol
  @Field var picture: String?
  /// The picture takes the tab's color, like a symbol
  @Field var tinted = false
  @Field var round = false
  /// Holding the tab does something
  @Field var holds = false

  static func == (a: TabPickItem, b: TabPickItem) -> Bool {
    a.label == b.label && a.symbol == b.symbol && a.openSymbol == b.openSymbol && a.picture == b.picture
      && a.tinted == b.tinted && a.round == b.round && a.holds == b.holds
  }
}

/// The tabs, as Apple's segmented control without its track. Its selection is the system's own liquid glass: it lifts under
/// the finger, bends the icons as it's dragged across them, and picks the tab it's let go on.
final class TabPickView: ExpoView, UIGestureRecognizerDelegate {
  let onPick = EventDispatcher()
  let onHoldTab = EventDispatcher()

  var items: [TabPickItem] = []
  var open = 0
  var accent = UIColor.tintColor
  var ink = UIColor.label

  private let control = UISegmentedControl()
  private var shown: [TabPickItem] = []
  private var pictures: [String: UIImage] = [:]
  private var loading: Set<String> = []
  private var openAtTouch = 0

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    control.accessibilityTraits.insert(.tabBar)
    control.addTarget(self, action: #selector(picked), for: .valueChanged)
    addSubview(control)
    // the control says nothing about a tap on the open tab, or about a hold
    let tap = UITapGestureRecognizer(target: self, action: #selector(tapped))
    tap.cancelsTouchesInView = false
    tap.delegate = self
    control.addGestureRecognizer(tap)
    let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
    hold.delegate = self
    control.addGestureRecognizer(hold)
  }

  func update() {
    if shown.count != items.count {
      control.removeAllSegments()
      for index in items.indices { control.insertSegment(with: nil, at: index, animated: false) }
      setNeedsLayout()
    }
    shown = items
    draw()
    if control.selectedSegmentIndex != open, items.indices.contains(open) { control.selectedSegmentIndex = open }
    control.selectedSegmentTintColor = ink.withAlphaComponent(0.14)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    control.frame = bounds
    control.layoutIfNeeded()
    hideTrack()
  }

  /// The track is drawn by the image views under the segments. Clearing it with a background image would also swap the glass
  /// selection for the old flat one.
  private func hideTrack() {
    for view in control.subviews.prefix(control.numberOfSegments) where view is UIImageView { view.alpha = 0 }
  }

  private func draw() {
    for (index, item) in items.enumerated() {
      let picture = image(for: item, open: index == open)
      picture?.accessibilityLabel = item.label
      control.setImage(picture, forSegmentAt: index)
    }
    hideTrack()
  }

  private func image(for item: TabPickItem, open: Bool) -> UIImage? {
    let color = open ? accent : ink
    if let address = item.picture {
      if let picture = pictures[address] {
        return UIGraphicsImageRenderer(size: CGSize(width: 32, height: 32)).image { _ in
          let frame = CGRect(x: 3, y: 3, width: 26, height: 26)
          if item.round {
            if open {
              color.setStroke()
              let ring = UIBezierPath(ovalIn: CGRect(x: 1, y: 1, width: 30, height: 30))
              ring.lineWidth = 2
              ring.stroke()
            }
            UIBezierPath(ovalIn: frame).addClip()
          }
          (item.tinted ? picture.withTintColor(color, renderingMode: .alwaysOriginal) : picture).draw(in: frame)
        }.withRenderingMode(.alwaysOriginal)
      }
      load(address)
    }
    let shape = UIImage.SymbolConfiguration(pointSize: 21, weight: .regular)
    return UIImage(systemName: open ? item.openSymbol : item.symbol, withConfiguration: shape)?.withTintColor(color, renderingMode: .alwaysOriginal)
  }

  private func load(_ address: String) {
    guard !loading.contains(address), let url = URL(string: address) else { return }
    loading.insert(address)
    Task { @MainActor [weak self] in
      let data = try? await URLSession.shared.data(from: url).0
      guard let self else { return }
      self.loading.remove(address)
      guard let picture = data.flatMap(UIImage.init(data:)) else { return }
      self.pictures[address] = picture
      self.draw()
    }
  }

  private func tab(at point: CGPoint) -> Int? {
    guard control.bounds.contains(point), !items.isEmpty else { return nil }
    let index = Int(point.x / (control.bounds.width / CGFloat(items.count)))
    return min(index, items.count - 1)
  }

  @objc private func picked() {
    guard control.selectedSegmentIndex != open else { return }
    onPick(["index": control.selectedSegmentIndex])
  }

  @objc private func tapped(_ tap: UITapGestureRecognizer) {
    if tab(at: tap.location(in: control)) == openAtTouch { onPick(["index": openAtTouch]) }
  }

  @objc private func held(_ hold: UILongPressGestureRecognizer) {
    guard hold.state == .began else { return }
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    onHoldTab()
  }

  func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    openAtTouch = open
    guard gesture is UILongPressGestureRecognizer else { return true }
    return tab(at: touch.location(in: control)).map { items[$0].holds } ?? false
  }

  func gestureRecognizer(_: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer) -> Bool { true }
}
