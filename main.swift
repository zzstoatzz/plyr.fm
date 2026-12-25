import AVFoundation
setvbuf(stdout, nil, _IOLBF, 0)
let url = URL(string: CommandLine.arguments[1])!
let item: AVPlayerItem
if variant == "plain" { item = AVPlayerItem(url: url) } else {
  item = AVPlayerItem(asset: ProgressiveLoader.asset(url: url, headers: [ProgressiveLoader.header: "audio/wav"])!, automaticallyLoadedAssetKeys: [.tracks, .duration])
}
let player = AVPlayer(playerItem: item)
player.isMuted = true
player.play()
let limit = Date().addingTimeInterval(14)
while Date() < limit {
  RunLoop.main.run(until: Date().addingTimeInterval(0.02))
  if item.status == .failed {
    let e = item.error! as NSError
    print("RESULT \(variant) FAILED \(Int(Date().timeIntervalSince(t0)*1000))ms \(e.domain) \(e.code) \(e.localizedDescription) under=\(e.userInfo[NSUnderlyingErrorKey] ?? "-")"); exit(0)
  }
  if player.currentTime().seconds > 0.6 { print("RESULT \(variant) PLAYED \(Int(Date().timeIntervalSince(t0)*1000))ms at=\(player.currentTime().seconds)"); exit(0) }
}
print("RESULT \(variant) STUCK status=\(item.status.rawValue) t=\(player.currentTime().seconds)"); exit(0)
