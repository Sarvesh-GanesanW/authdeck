import Foundation

/// Decides when to report progress (at most every `interval`) and the speed over the last
/// `window` seconds. Callers pass the time, so tests can drive it.
struct ProgressMeter {
  var interval: TimeInterval = 0.25
  var window: TimeInterval = 3

  private var samples: [(time: TimeInterval, bytes: Int64)] = []
  private var lastReport: TimeInterval = -.infinity

  init(interval: TimeInterval = 0.25, window: TimeInterval = 3) {
    self.interval = interval
    self.window = window
  }

  /// Records `bytes` done at `time`; returns the speed in bytes per second when a report is due.
  mutating func record(bytes: Int64, at time: TimeInterval, force: Bool = false) -> Double? {
    // Only report times are kept as samples: callers record every few KiB, and the speed only
    // needs a handful of points per window.
    guard force || time - lastReport >= interval else { return nil }
    lastReport = time
    samples.append((time, bytes))
    samples.removeAll { time - $0.time > window }
    return speed()
  }

  private func speed() -> Double {
    guard let first = samples.first, let last = samples.last, last.time > first.time else { return 0 }
    return max(0, Double(last.bytes - first.bytes) / (last.time - first.time))
  }
}
