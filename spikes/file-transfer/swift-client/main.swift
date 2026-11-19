import Foundation

private let mib = 1024 * 1024
private let deviceId = "spike-swift"
private let agentHost = "127.0.0.1"

/// `--name value` pairs after the command word.
private func options(_ args: [String]) -> [String: String] {
    stride(from: 1, to: args.count - 1, by: 2).reduce(into: [String: String]()) { $0[String(args[$1].dropFirst(2))] = args[$1 + 1] }
}

private func cpuMillis() -> Int {
    var usage = rusage()
    getrusage(RUSAGE_SELF, &usage)
    let millis = { (time: timeval) in Int(time.tv_sec) * 1000 + Int(time.tv_usec) / 1000 }
    return millis(usage.ru_utime) + millis(usage.ru_stime)
}

private func agentSession(_ control: ControlLink, _ offer: [String: Any], parallel: Int, stats: RunStats, pinOverride: String?) -> AgentSession {
    let transferId = offer["transferId"] as! String
    let tokens = TokenHolder(control: control, transferId: transferId, initial: offer["token"] as! String)
    return AgentSession(baseURL: URL(string: "https://\(agentHost):\(offer["port"] as! Int)")!, transferId: transferId,
                        pin: pinOverride ?? offer["spkiSha256"] as! String, tokens: tokens, stats: stats, parallel: parallel)
}

private func upload(_ opts: [String: String], control: ControlLink, stats: RunStats) throws -> [String: Any] {
    let path = opts["file"]!
    let parallel = Int(opts["parallel"]!)!
    let size = (try FileManager.default.attributesOfItem(atPath: path)[.size] as! NSNumber).int64Value
    let offer = try opts["transfer"].map { try control.newToken(transferId: $0) }
        ?? control.offerUpload(name: (path as NSString).lastPathComponent, size: size, chunkSize: Int(opts["chunk-mib"]!)! * mib)
    FileHandle.standardError.write("transfer \(offer["transferId"]!)\n".data(using: .utf8)!)
    let fd = open(path, O_RDONLY)
    guard fd >= 0 else { throw FatalTransferError(description: "Cannot open \(path).") }
    defer { close(fd) }
    let agent = agentSession(control, offer, parallel: parallel, stats: stats, pinOverride: opts["pin"])
    return try Uploader(agent: agent, fd: fd, parallel: parallel).run()
}

private func download(_ opts: [String: String], control: ControlLink, stats: RunStats) throws -> [String: Any] {
    let dest = URL(fileURLWithPath: opts["dest"]!)
    let part = dest.appendingPathExtension("part")
    let stateFile = part.appendingPathExtension("json")
    let parallel = Int(opts["parallel"]!)!
    let saved = DownloadState.load(stateFile)
    let offer = try saved.map { try control.newToken(transferId: $0.transferId) }
        ?? control.offerDownload(path: opts["source"]!, chunkSize: Int(opts["chunk-mib"]!)! * mib)
    FileHandle.standardError.write("transfer \(offer["transferId"]!)\n".data(using: .utf8)!)
    let agent = agentSession(control, offer, parallel: parallel, stats: stats, pinOverride: opts["pin"])
    let state = try saved ?? {
        let status = try agent.status()
        return DownloadState(file: stateFile, transferId: agent.transferId, size: (status["size"] as! NSNumber).int64Value, chunkSize: status["chunkSize"] as! Int)
    }()
    try state.saveNow()
    let placed = try Downloader(agent: agent, state: state, parallel: parallel).run(part: part, folder: dest.deletingLastPathComponent(), name: dest.lastPathComponent)
    try FileManager.default.removeItem(at: stateFile)
    return ["savedAs": placed.lastPathComponent, "size": state.size]
}

private func printJSON(_ object: [String: Any]) {
    let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    print(String(data: data, encoding: .utf8)!)
}

let args = CommandLine.arguments.dropFirst().map { $0 }
let opts = options(args)
let control = ControlLink(baseURL: URL(string: opts["control"] ?? "http://127.0.0.1:47681")!, deviceId: deviceId)
let stats = RunStats()
let startedAt = Date()
let cpuBefore = cpuMillis()
do {
    let reply: [String: Any]
    switch args.first {
    case "upload": reply = try upload(opts, control: control, stats: stats)
    case "download": reply = try download(opts, control: control, stats: stats)
    default: throw FatalTransferError(description: "Usage: upload --file F | download --source S --dest D, with --chunk-mib N --parallel N")
    }
    let wallMs = Int(Date().timeIntervalSince(startedAt) * 1000)
    let bytes = (reply["size"] as! NSNumber).int64Value
    printJSON(["ok": true, "client": "swift", "direction": args.first!, "bytes": bytes, "wallMs": wallMs,
               "mbPerSecond": Double(bytes) / Double(mib) / (Double(wallMs) / 1000), "cpuMs": cpuMillis() - cpuBefore,
               "retries": stats.retries, "corruptChunks": stats.corruptChunks, "tokenRenewals": stats.tokenRenewals, "chunksMoved": stats.chunksMoved,
               "savedAs": reply["savedAs"] ?? ""])
    exit(0)
} catch {
    printJSON(["ok": false, "error": "\(error)"])
    exit(2)
}
