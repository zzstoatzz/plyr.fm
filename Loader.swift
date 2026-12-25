import Foundation
let variant = ProcessInfo.processInfo.arguments.count > 2 ? ProcessInfo.processInfo.arguments[2] : "now"
let t0 = Date()
func trace(_ s: String) { print("    \(Int(Date().timeIntervalSince(t0) * 1000))ms \(s)") }
import AVFoundation
import UniformTypeIdentifiers

/// Plays a URL whose server ignores Range requests, such as a PDS serving a
/// space blob, without waiting for the whole file: one download runs start to
/// finish and AVPlayer's range requests are answered from what has arrived.
/// A source opts in with the `X-Plyr-Progressive` header, whose value is the
/// audio's media type; the header itself is never sent.
final class ProgressiveLoader: NSObject, AVAssetResourceLoaderDelegate, URLSessionDataDelegate {
  static let header = "X-Plyr-Progressive"
  private static let scheme = "plyr-progressive"
  private static var retainKey: UInt8 = 0

  private let url: URL
  private let headers: [String: String]
  private let contentType: String
  private let queue = DispatchQueue(label: "fm.plyr.progressive")
  private var session: URLSession?
  private var received = Data()
  private var length: Int64?
  private var finished = false
  private var failure: Error?
  private var pending: [AVAssetResourceLoadingRequest] = []
  private var layout = Layout.unread
  private var skippedTail = false

  private enum Layout {
    /// too few bytes have arrived to tell
    case unread
    /// a WAV or AIFF whose samples end at this offset
    case pcm(end: Int64)
    case other
  }

  private init(url: URL, headers: [String: String], mimeType: String) {
    self.url = url
    self.headers = headers
    self.contentType = UTType(mimeType: mimeType)?.identifier ?? UTType.mp3.identifier
  }

  /// An asset reading `url` progressively, or nil when the source didn't ask for it.
  static func asset(url: URL, headers: [String: String]) -> AVURLAsset? {
    guard let mimeType = headers[header],
          var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
    components.scheme = scheme
    guard let custom = components.url else { return nil }
    var sent = headers
    sent.removeValue(forKey: header)
    let loader = ProgressiveLoader(url: url, headers: sent, mimeType: mimeType)
    let asset = AVURLAsset(url: custom)
    asset.resourceLoader.setDelegate(loader, queue: loader.queue)
    // the resource loader holds its delegate weakly
    objc_setAssociatedObject(asset, &retainKey, loader, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    return asset
  }

  deinit {
    session?.invalidateAndCancel()
  }

  // MARK: AVAssetResourceLoaderDelegate (on `queue`)

  func resourceLoader(_ resourceLoader: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource loadingRequest: AVAssetResourceLoadingRequest) -> Bool {
    let d = loadingRequest.dataRequest
    trace("ask info=\(loadingRequest.contentInformationRequest != nil) off=\(d?.requestedOffset ?? -1) len=\(d?.requestedLength ?? -1) toEnd=\(d?.requestsAllDataToEndOfResource ?? false) have=\(received.count)")
    startDownload()
    pending.append(loadingRequest)
    serve()
    return true
  }

  func resourceLoader(_ resourceLoader: AVAssetResourceLoader, didCancel loadingRequest: AVAssetResourceLoadingRequest) {
    trace("cancel off=\(loadingRequest.dataRequest?.requestedOffset ?? -1)")
    pending.removeAll { $0 === loadingRequest }
  }

  private func startDownload() {
    guard session == nil else { return }
    let delegateQueue = OperationQueue()
    delegateQueue.maxConcurrentOperationCount = 1
    delegateQueue.underlyingQueue = queue
    let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: delegateQueue)
    self.session = session
    var request = URLRequest(url: url)
    for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
    session.dataTask(with: request).resume()
  }

  // MARK: URLSessionDataDelegate (on `queue`)

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
      failure = NSError(domain: "fm.plyr.progressive", code: (response as? HTTPURLResponse)?.statusCode ?? -1)
      completionHandler(.cancel)
      serve()
      return
    }
    if response.expectedContentLength > 0 { length = response.expectedContentLength }
    completionHandler(.allow)
    serve()
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    received.append(data)
    if case .unread = layout { layout = readLayout() }
    serve()
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    finished = true
    if let error, failure == nil { failure = error }
    if failure == nil { length = Int64(received.count) }
    serve()
    session.finishTasksAndInvalidate()
  }

  // MARK: answering AVPlayer

  private func serve() {
    pending.removeAll { request in
      if request.isCancelled { return true }
      if let failure {
        request.finishLoading(with: failure)
        return true
      }
      return answer(request)
    }
  }

  /// true once `request` is fully answered
  private func answer(_ request: AVAssetResourceLoadingRequest) -> Bool {
    if case .unread = layout, !finished { return false }
    // AVPlayer reads whatever follows a WAV's samples before it plays, so the file is given as ending with them
    var length = length
    if case .pcm(let end) = layout { length = length.map { min($0, end) } }
    if let info = request.contentInformationRequest {
      guard let length else { return false }
      info.contentType = contentType
      info.contentLength = length
      info.isByteRangeAccessSupported = true
    }
    guard let data = request.dataRequest else {
      request.finishLoading()
      return true
    }
    let available = min(Int64(received.count), length ?? .max)
    let end: Int64? = data.requestsAllDataToEndOfResource ? length : data.requestedOffset + Int64(data.requestedLength)
    let start = data.currentOffset
    if variant != "wait", let length, skipsTail(from: start, available: available, length: length) {
      trace("skip tail off=\(start) len=\(data.requestedLength)")
      if variant == "zeros" { data.respond(with: Data(count: Int(min(Int64(data.requestedLength), length - start)))) }
      request.finishLoading()
      return true
    }
    if start < available {
      let upTo = min(available, end ?? available)
      if upTo > start { data.respond(with: received.subdata(in: Int(start)..<Int(upTo))) }
    }
    let done = if let end { data.currentOffset >= end } else { finished && data.currentOffset >= available }
    if done || (finished && data.currentOffset >= available) {
      request.finishLoading()
      return true
    }
    return false
  }

  /// Before playing a WAV or AIFF, AVPlayer also reads the last block of the file, which a single download only
  /// reaches last. Finishing that one request without data starts playback from the bytes at hand, and AVPlayer asks
  /// for the block again as it plays. Other formats can keep what they need to play there, so they wait for it.
  private func skipsTail(from start: Int64, available: Int64, length: Int64) -> Bool {
    guard case .pcm = layout, !skippedTail, start > available, length - start <= 131_072 else { return false }
    skippedTail = true
    return true
  }

  private func readLayout() -> Layout {
    func name(_ at: Int) -> String? {
      received.count >= at + 4 ? String(bytes: received[at..<at + 4], encoding: .isoLatin1) : nil
    }
    guard let container = name(0), let kind = name(8) else { return .unread }
    let format: String, samples: String, bigEndian: Bool
    switch (container, kind) {
    case ("RIFF", "WAVE"), ("RF64", "WAVE"), ("BW64", "WAVE"): (format, samples, bigEndian) = ("fmt ", "data", false)
    case ("FORM", "AIFF"), ("FORM", "AIFC"): (format, samples, bigEndian) = ("COMM", "SSND", true)
    default: return .other
    }
    var at = 12, sawFormat = false
    while let chunk = name(at), received.count >= at + 8 {
      let field = received[at + 4..<at + 8]
      let size = (bigEndian ? Array(field) : field.reversed()).reduce(0) { $0 << 8 | Int($1) }
      if chunk == samples {
        guard sawFormat else { return .other }
        // a file written as a stream can leave its size empty
        return .pcm(end: size == 0 ? .max : Int64(at + 8 + size))
      }
      if chunk == format { sawFormat = true }
      at += 8 + size + size % 2
    }
    return .unread
  }
}
