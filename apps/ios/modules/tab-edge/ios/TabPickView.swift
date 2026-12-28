import ExpoModulesCore
import UIKit

struct TabPickItem: Record {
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
}

/// Apple's segmented control, lifting its glass wherever the finger lands as a tab bar does. On its own it only lifts from
/// the segment that's already selected.
final class TabPickControl: UISegmentedControl {
  /// A tab was let go on or tapped, the open one too. Once per press.
  var onPick: (Int) -> Void = { _ in }
  private var before: Int?
  private var told: Int?

  override init(frame: CGRect) {
    super.init(frame: frame)
    // VoiceOver picks without a touch. A drag's own change also comes here, just after its touch ended and was told
    addAction(UIAction { [weak self] _ in
      guard let self, self.before == nil, self.selectedSegmentIndex != self.told else { return }
      self.tell()
    }, for: .valueChanged)
  }

  required init?(coder: NSCoder) { fatalError("not used") }

  /// Marks the open tab. During a press the glass belongs to the finger, so it's only what a cancelled press goes back to.
  func show(_ index: Int) {
    guard before == nil else { before = index; return }
    told = index
    if selectedSegmentIndex != index { selectedSegmentIndex = index }
  }

  private func tell() {
    told = selectedSegmentIndex
    onPick(selectedSegmentIndex)
  }

  func segment(at point: CGPoint) -> Int? {
    guard numberOfSegments > 0, bounds.width > 0 else { return nil }
    return max(0, min(numberOfSegments - 1, Int(point.x / bounds.width * CGFloat(numberOfSegments))))
  }

  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    before = selectedSegmentIndex
    // at accessibility sizes a press shows the system's large label instead
    if !traitCollection.preferredContentSizeCategory.isAccessibilityCategory,
      let under = touches.first.flatMap({ segment(at: $0.location(in: self)) }) { selectedSegmentIndex = under }
    super.touchesBegan(touches, with: event)
  }

  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    super.touchesEnded(touches, with: event)
    before = nil
    tell()
  }

  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    super.touchesCancelled(touches, with: event)
    if let before { selectedSegmentIndex = before }
    before = nil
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

  private let control = TabPickControl(frame: .zero)
  private var pictures: [String: UIImage] = [:]
  private var loading: Set<String> = []

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    control.accessibilityTraits.insert(.tabBar)
    control.onPick = { [weak self] index in self?.onPick(["index": index]) }
    addSubview(control)
    let hold = UILongPressGestureRecognizer(target: self, action: #selector(held))
    hold.delegate = self
    control.addGestureRecognizer(hold)
  }

  func update() {
    if control.numberOfSegments != items.count {
      control.removeAllSegments()
      for index in items.indices { control.insertSegment(with: nil, at: index, animated: false) }
      setNeedsLayout()
    }
    draw()
    if items.indices.contains(open) { control.show(open) }
    control.selectedSegmentTintColor = ink.withAlphaComponent(0.14)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    control.frame = bounds
    control.layoutIfNeeded()
    hideTrack()
  }

  /// The track is drawn by the image views that sit right in the control; the icons are deeper. Clearing it with a
  /// background image would also swap the glass selection for the old flat one.
  private func hideTrack() {
    for view in control.subviews where view is UIImageView { view.alpha = 0 }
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

  @objc private func held(_ hold: UILongPressGestureRecognizer) {
    guard hold.state == .began else { return }
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    onHoldTab()
  }

  func gestureRecognizer(_: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    control.segment(at: touch.location(in: control)).map { items[$0].holds } ?? false
  }

  func gestureRecognizer(_: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith _: UIGestureRecognizer) -> Bool { true }
}
