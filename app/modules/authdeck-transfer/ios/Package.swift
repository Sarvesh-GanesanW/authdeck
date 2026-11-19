// swift-tools-version:5.9
// The transfer engine and its tests, built without the app or Expo: the app builds the same
// Engine/ sources through AuthdeckTransfer.podspec. Run on a simulator with
// `xcodebuild test -scheme AuthdeckTransferEngine-Package -destination 'id=<udid>'`
// (Tests/run-tests.sh does all of it).
import PackageDescription

let package = Package(
  name: "AuthdeckTransferEngine",
  platforms: [.iOS("16.4")],
  products: [.library(name: "AuthdeckTransferEngine", targets: ["AuthdeckTransferEngine"])],
  targets: [
    .target(name: "AuthdeckTransferEngine", path: "Engine"),
    .testTarget(name: "EngineTests", dependencies: ["AuthdeckTransferEngine"], path: "Tests/Unit", resources: [.copy("Fixtures")]),
    .testTarget(name: "IntegrationTests", dependencies: ["AuthdeckTransferEngine"], path: "Tests/Integration", exclude: ["serve-spike.mjs"]),
  ]
)
