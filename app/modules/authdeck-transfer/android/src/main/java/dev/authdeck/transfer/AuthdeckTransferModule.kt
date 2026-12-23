package dev.authdeck.transfer

import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val EVENT_PROGRESS = "onProgress"
private const val EVENT_DONE = "onDone"
private const val EVENT_FAILED = "onFailed"
private const val EVENT_CANCELLED = "onCancelled"
private const val EVENT_PAUSED = "onPaused"
private const val EVENT_NEEDS_TOKEN = "onNeedsToken"
private const val EVENT_SHARED = "onShared"

/**
 * The JS face of the transfer engine; the contract is modules/authdeck-transfer/index.ts. Every
 * method validates its input and rejects with a `TransferErrorCode`; the work happens in
 * [TransferManager] and the background job, and no file byte crosses the bridge.
 */
class AuthdeckTransferModule : Module() {
  private val manager: TransferManager
    get() = TransferManager.get(requireNotNull(appContext.reactContext) { "React context is gone" })

  private val emitter = object : TransferEvents {
    override fun progress(transferId: String, bytesDone: Long, bytesTotal: Long, bytesPerSecond: Long) =
      sendEvent(EVENT_PROGRESS, mapOf("transferId" to transferId, "bytesDone" to bytesDone, "bytesTotal" to bytesTotal, "bytesPerSecond" to bytesPerSecond))

    override fun done(transferId: String, size: Long, savedUri: String?, savedName: String?) =
      sendEvent(EVENT_DONE, withoutNulls("transferId" to transferId, "size" to size, "savedUri" to savedUri, "savedName" to savedName))

    override fun failed(transferId: String, code: TransferErrorCode, message: String) =
      sendEvent(EVENT_FAILED, mapOf("transferId" to transferId, "code" to code.wire, "message" to message))

    override fun cancelled(transferId: String) = sendEvent(EVENT_CANCELLED, mapOf("transferId" to transferId))

    override fun paused(transferId: String, reason: PauseReason) =
      sendEvent(EVENT_PAUSED, mapOf("transferId" to transferId, "reason" to reason.wire))

    override fun needsToken(transferId: String) = sendEvent(EVENT_NEEDS_TOKEN, mapOf("transferId" to transferId))

    override fun shared(items: List<SharedItem>) = sendEvent(EVENT_SHARED, mapOf("items" to items.map(::sharedItemToJs)))
  }

  override fun definition() = ModuleDefinition {
    Name("AuthdeckTransfer")

    Events(EVENT_PROGRESS, EVENT_DONE, EVENT_FAILED, EVENT_CANCELLED, EVENT_PAUSED, EVENT_NEEDS_TOKEN, EVENT_SHARED)

    OnCreate { manager.events = emitter }

    OnDestroy {
      val current = manager
      if (current.events === emitter) current.events = null
    }

    AsyncFunction("startUpload") { start: Map<String, Any?>, promise: Promise ->
      settle(promise) { manager.start(parseStart(start, Direction.UPLOAD)) }
    }

    AsyncFunction("startDownload") { start: Map<String, Any?>, promise: Promise ->
      settle(promise) { manager.start(parseStart(start, Direction.DOWNLOAD)) }
    }

    AsyncFunction("provideToken") { transferId: Any?, token: Any?, endpoint: Map<String, Any?>?, promise: Promise ->
      settle(promise) {
        manager.provideToken(
          requireTransferId(transferId),
          requireToken(token),
          endpoint?.let(::parseEndpoint),
        )
      }
    }

    AsyncFunction("pause") { transferId: Any?, promise: Promise ->
      settle(promise) { manager.pause(requireTransferId(transferId)) }
    }

    AsyncFunction("resume") { transferId: Any?, token: Any?, endpoint: Map<String, Any?>?, promise: Promise ->
      settle(promise) {
        manager.resume(
          requireTransferId(transferId),
          token?.let(::requireToken),
          endpoint?.let(::parseEndpoint),
        )
      }
    }

    AsyncFunction("cancel") { transferId: Any?, promise: Promise ->
      settle(promise) { manager.cancel(requireTransferId(transferId)) }
    }

    AsyncFunction("forget") { transferId: Any?, promise: Promise ->
      settle(promise) { manager.forget(requireTransferId(transferId)) }
    }

    AsyncFunction("listTransfers") { promise: Promise ->
      settle(promise) { manager.list().map(::recordToJs) }
    }

    AsyncFunction("takeSharedItems") { promise: Promise ->
      settle(promise) { manager.sharedInbox.take().map(::sharedItemToJs) }
    }

    AsyncFunction("dismissShared") { uris: List<Any?>?, promise: Promise ->
      settle(promise) { manager.dismissShared(parseUriList(uris)) }
    }
  }

  /** Resolves with [work]'s result; a [TransferFailure] rejects with its code, anything else with `internal`. */
  private fun settle(promise: Promise, work: () -> Any?) {
    try {
      val result = work()
      promise.resolve(if (result == Unit) null else result)
    } catch (failure: TransferFailure) {
      promise.reject(failure.code.wire, failure.message, null)
    } catch (bug: Exception) {
      // Only the class: messages can carry file paths or URIs.
      Log.e("AuthdeckTransfer", "a module call crashed: ${bug.javaClass.name}")
      promise.reject(TransferErrorCode.INTERNAL.wire, TransferRunner.messageFor(TransferErrorCode.INTERNAL), null)
    }
  }
}

/** Validates a JS `AgentEndpoint` (`host`, `port`, `spkiSha256`) and rejects invalid hosts with `bad_input`. */
internal fun parseEndpoint(map: Map<String, Any?>): AgentAddress {
  val rawHost = requireString(map, "host").takeIf { it.isNotBlank() } ?: badInput("host is empty")
  val port = requireWholeNumber(map, "port").toInt().takeIf(TransferLimits::isPort) ?: badInput("port must be 1–65535")
  val pin = requireString(map, "spkiSha256").takeIf(TransferLimits::isPin)
    ?: badInput("spkiSha256 must be 64 lowercase hex characters")
  val address = AgentAddress(normalizeHost(rawHost), port, pin)
  if (address.canonicalHost() == null) badInput("host is not a valid network address")
  return address
}

internal fun parseUriList(uris: List<Any?>?): List<String> {
  val list = uris ?: badInput("uris must be an array of strings")
  return list.map { (it as? String) ?: badInput("uris must be an array of strings") }
}

/** Checks a JS `UploadStart` / `DownloadStart` and turns it into a [TransferStart]; rejects with `bad_input`. */
internal fun parseStart(start: Map<String, Any?>, direction: Direction): TransferStart {
  val address = parseEndpoint(start)
  val chunkSize = requireWholeNumber(start, "chunkSize")
    .takeIf { it in TransferLimits.MIN_CHUNK_SIZE.toLong()..TransferLimits.MAX_CHUNK_SIZE.toLong() }?.toInt()
    ?: badInput("chunkSize must be 1–64 MiB")
  val connections = requireWholeNumber(start, "connections")
    .takeIf { it in TransferLimits.MIN_CONNECTIONS.toLong()..TransferLimits.MAX_CONNECTIONS.toLong() }?.toInt()
    ?: badInput("connections must be 1–8")
  val size = requireWholeNumber(start, "size").takeIf { it in 0L..TransferLimits.MAX_FILE_SIZE } ?: badInput("size must be 0 to 1 TiB")
  val name = requireString(start, "name").takeIf(::isPlainFileName) ?: badInput("name must be a plain file name")
  val sourceUri = if (direction == Direction.UPLOAD) requireSourceUri(start) else null
  return TransferStart(
    direction = direction,
    transferId = requireTransferId(start["transferId"]),
    address = address,
    token = requireToken(start["token"]),
    chunkSize = chunkSize,
    connections = connections,
    name = name,
    size = size,
    sourceUri = sourceUri,
  )
}

private fun requireSourceUri(start: Map<String, Any?>): String =
  requireString(start, "sourceUri").takeIf { it.startsWith("content://") || it.startsWith("file://") }
    ?: badInput("sourceUri must be a content:// or file:// URI")

internal fun requireTransferId(value: Any?): String =
  (value as? String)?.takeIf(TransferLimits::isTransferId) ?: badInput("transferId must be 32 lowercase hex characters")

/** The token's shape only; its value never appears in a message. */
internal fun requireToken(value: Any?): String =
  (value as? String)?.takeIf(TransferLimits::isToken) ?: badInput("token is not an ft1_ token")

private fun requireString(map: Map<String, Any?>, key: String): String = map[key] as? String ?: badInput("$key must be a string")

/** JS numbers arrive as Double; only whole, safe integers are accepted. */
private fun requireWholeNumber(map: Map<String, Any?>, key: String): Long {
  val number = (map[key] as? Number)?.toDouble() ?: badInput("$key must be a number")
  if (number.isNaN() || number != Math.floor(number) || Math.abs(number) > MAX_SAFE_INTEGER) badInput("$key must be a whole number")
  return number.toLong()
}

private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991.0

private fun badInput(message: String): Nothing = throw TransferFailure(TransferErrorCode.BAD_INPUT, message)

private fun withoutNulls(vararg pairs: Pair<String, Any?>): Map<String, Any> =
  pairs.mapNotNull { (key, value) -> value?.let { key to it } }.toMap()

internal fun recordToJs(transfer: StoredTransfer): Map<String, Any> = withoutNulls(
  "transferId" to transfer.transferId,
  "direction" to transfer.direction.wire,
  "name" to (transfer.savedName ?: transfer.name),
  "size" to transfer.size,
  "bytesDone" to transfer.bytesDone,
  "state" to transfer.state.wire,
  "host" to transfer.host,
  "port" to transfer.port,
  "updatedAt" to transfer.updatedAt,
  "savedUri" to transfer.savedUri,
  "error" to transfer.error?.wire,
)

internal fun sharedItemToJs(item: SharedItem): Map<String, Any?> =
  mapOf("uri" to item.uri, "name" to item.name, "size" to item.size, "mimeType" to item.mimeType)
