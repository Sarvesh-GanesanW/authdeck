package dev.authdeck.ftspike

import java.lang.management.ManagementFactory
import java.nio.file.Files
import java.nio.file.Path
import kotlin.system.exitProcess
import org.json.JSONObject

private const val MIB = 1024 * 1024
private const val DEVICE_ID = "spike-kotlin"
private const val AGENT_HOST = "127.0.0.1"

/** `--name value` pairs after the command word. */
private fun options(args: Array<String>): Map<String, String> =
    args.drop(1).chunked(2).associate { (flag, value) -> flag.removePrefix("--") to value }

private fun cpuMillis(): Long =
    (ManagementFactory.getOperatingSystemMXBean() as com.sun.management.OperatingSystemMXBean).processCpuTime / 1_000_000

private fun session(control: ControlLink, offer: JSONObject, parallel: Int, stats: RunStats, pinOverride: String?): TransferSession {
    val transferId = offer.getString("transferId")
    val pin = pinOverride ?: offer.getString("spkiSha256")
    val client = pinnedClient(AGENT_HOST, pin, parallel)
    val tokens = TokenHolder(control, transferId, offer.getString("token"))
    return TransferSession(client, "https://$AGENT_HOST:${offer.getInt("port")}", transferId, tokens, stats)
}

private fun upload(opts: Map<String, String>, control: ControlLink, stats: RunStats): JSONObject {
    val file = Path.of(opts.getValue("file"))
    val chunkSize = opts.getValue("chunk-mib").toInt() * MIB
    val offer = opts["transfer"]?.let { control.newToken(it) }
        ?: control.offerUpload(file.fileName.toString(), Files.size(file), chunkSize)
    System.err.println("transfer ${offer.getString("transferId")}")
    return Uploader(session(control, offer, opts.getValue("parallel").toInt(), stats, opts["pin"]), file, opts.getValue("parallel").toInt()).run()
}

private fun download(opts: Map<String, String>, control: ControlLink, stats: RunStats): JSONObject {
    val dest = Path.of(opts.getValue("dest"))
    val part = dest.resolveSibling("${dest.fileName}.part")
    val stateFile = dest.resolveSibling("${dest.fileName}.part.json")
    val saved = DownloadState.load(stateFile)
    val offer = saved?.let { control.newToken(it.transferId) }
        ?: control.offerDownload(opts.getValue("source"), opts.getValue("chunk-mib").toInt() * MIB)
    System.err.println("transfer ${offer.getString("transferId")}")
    val parallel = opts.getValue("parallel").toInt()
    val transfer = session(control, offer, parallel, stats, opts["pin"])
    val state = saved ?: transfer.status().let { DownloadState(stateFile, transfer.transferId, it.getLong("size"), it.getInt("chunkSize"), mutableMapOf()) }
    state.save()
    val placed = Downloader(transfer, state, part, parallel).run(dest.parent, dest.fileName.toString())
    Files.delete(stateFile)
    return JSONObject().put("savedAs", placed.fileName.toString()).put("size", state.size)
}

fun main(args: Array<String>) {
    val command = args.firstOrNull()
    val opts = options(args)
    val control = ControlLink(opts["control"] ?: "http://127.0.0.1:47681", DEVICE_ID)
    val stats = RunStats()
    val startedAt = System.nanoTime()
    val cpuBefore = cpuMillis()
    val reply = try {
        when (command) {
            "upload" -> upload(opts, control, stats)
            "download" -> download(opts, control, stats)
            else -> throw IllegalArgumentException("Usage: upload --file F | download --source S --dest D, with --chunk-mib N --parallel N")
        }
    } catch (error: FatalTransferError) {
        println(JSONObject().put("ok", false).put("error", error.message))
        exitProcess(2)
    }
    val wallMs = (System.nanoTime() - startedAt) / 1_000_000
    val bytes = reply.getLong("size")
    println(
        JSONObject().put("ok", true).put("client", "kotlin").put("direction", command).put("bytes", bytes)
            .put("wallMs", wallMs).put("mbPerSecond", bytes / MIB.toDouble() / (wallMs / 1000.0))
            .put("cpuMs", cpuMillis() - cpuBefore).put("retries", stats.retries).put("corruptChunks", stats.corruptChunks)
            .put("tokenRenewals", stats.tokenRenewals).put("chunksMoved", stats.chunksMoved.get()).put("savedAs", reply.getString("savedAs")),
    )
    exitProcess(0)
}
