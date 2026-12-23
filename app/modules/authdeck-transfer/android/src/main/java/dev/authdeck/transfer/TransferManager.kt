package dev.authdeck.transfer

import android.content.Context
import android.net.Network
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.util.concurrent.ConcurrentHashMap

private const val TAG = "AuthdeckTransfer"

/** How often a running transfer refreshes its notification. */
private const val NOTIFICATION_EVERY_MS = 1_000L

/** What the module reports to JavaScript; every call may come from any thread. */
interface TransferEvents {
  fun progress(transferId: String, bytesDone: Long, bytesTotal: Long, bytesPerSecond: Long)

  fun done(transferId: String, size: Long, savedUri: String?, savedName: String?)

  fun failed(transferId: String, code: TransferErrorCode, message: String)

  fun cancelled(transferId: String)

  fun paused(transferId: String, reason: PauseReason)

  fun needsToken(transferId: String)

  fun shared(items: List<SharedItem>)
}

/** What JavaScript sends to start a transfer, validated (see the module). */
data class TransferStart(
  val direction: Direction,
  val transferId: String,
  val address: AgentAddress,
  val token: String,
  val chunkSize: Int,
  val connections: Int,
  val name: String,
  val size: Long,
  /** Uploads only. */
  val sourceUri: String? = null,
)

/** The bookkeeping for a run in this process. */
private class ActiveRun(val stop: StopSignal)

/**
 * Owns every transfer in the process: the stored state, the tokens (memory only), the runs, and
 * the events. The module, the background job, the notification buttons and the share screen all
 * go through the one instance from [get]. [freeBytes] reads the free space where downloads land
 * (the saver's, unless a test says otherwise).
 */
class TransferManager internal constructor(
  private val context: Context,
  private val store: TransferStore,
  private val background: BackgroundRunner,
  private val grants: SourceGrants = SourceGrants(ContentResolverGrants(context.contentResolver)),
  freeBytes: (() -> Long)? = null,
) {
  @Volatile var events: TransferEvents? = null

  val sharedInbox = SharedInbox(context) { items -> events?.shared(items) }

  private val gates = ConcurrentHashMap<String, TokenGate>()
  private val runs = ConcurrentHashMap<String, ActiveRun>()
  private val meters = ConcurrentHashMap<String, ProgressMeter>()
  private val notifiedAt = ConcurrentHashMap<String, Long>()
  private val uploads = UploadSources(context)
  private val saver = DownloadSaver(context)
  private val space = DownloadSpace(freeBytes ?: saver::freeBytes)
  private val notifications = TransferNotifications(context)

  fun storedTransfer(transferId: String): StoredTransfer? = store.get(transferId)

  /** Starts a new transfer, or resumes one native already knows, with the endpoint and token JavaScript just got. */
  fun start(request: TransferStart) {
    val known = store.get(request.transferId)
    if (known == null) {
      startNew(request)
      return
    }
    if (known.direction != request.direction || known.state == TransferState.DONE || known.state == TransferState.CANCELLED) {
      throw TransferFailure(TransferErrorCode.BAD_INPUT, "Transfer ${short(request.transferId)} already ${known.state.wire}; forget it before reusing its id.")
    }
    store.update(request.transferId) {
      it.copy(host = request.address.host, port = request.address.port, spkiSha256 = request.address.spkiSha256Hex, connections = request.connections, error = null)
    }
    resume(request.transferId, request.token)
  }

  fun provideToken(transferId: String, token: String) {
    val transfer = requireKnown(transferId)
    gateFor(transferId).provide(token)
    if (runs.containsKey(transferId)) {
      store.update(transferId) { it.copy(state = TransferState.RUNNING) }
    } else if (transfer.state == TransferState.WAITING_TOKEN) {
      admitIfDownload(transfer) { schedule(transfer, revertTo = TransferState.WAITING_TOKEN) }
    }
  }

  fun pause(transferId: String) {
    val transfer = requireKnown(transferId)
    if (transfer.state.isFinal) return
    // Also when already paused: Android may have queued the job again after stopping it.
    background.cancel(transferId)
    val run = runs[transferId]
    if (run != null) {
      run.stop.stop(StopReason.Paused(PauseReason.PERSON))
    } else if (transfer.state != TransferState.PAUSED) {
      store.update(transferId) { it.copy(state = TransferState.PAUSED) }
      events?.paused(transferId, PauseReason.PERSON)
    }
  }

  fun resume(transferId: String, token: String?) {
    val transfer = requireKnown(transferId)
    if (transfer.state == TransferState.DONE || transfer.state == TransferState.CANCELLED) {
      throw TransferFailure(TransferErrorCode.BAD_INPUT, "Transfer ${short(transferId)} already ${transfer.state.wire}.")
    }
    token?.let { gateFor(transferId).provide(it) }
    if (runs.containsKey(transferId)) {
      store.update(transferId) { it.copy(state = TransferState.RUNNING) }
      return
    }
    if (!gateFor(transferId).hasToken) {
      admitIfDownload(transfer) {
        store.update(transferId) { it.copy(state = TransferState.WAITING_TOKEN) }
        events?.needsToken(transferId)
      }
      return
    }
    if (transfer.state == TransferState.RUNNING && background.isScheduled(transferId)) return
    admitIfDownload(transfer) {
      schedule(transfer.copy(error = null), revertTo = if (transfer.state == TransferState.RUNNING) TransferState.PAUSED else transfer.state)
    }
  }

  /**
   * Runs [register], which makes [transfer] an open download, only if the phone has room for it
   * and every other open download (see [DownloadSpace]). Uploads write nothing here.
   */
  private fun <T> admitIfDownload(transfer: StoredTransfer, register: () -> T): T =
    if (transfer.direction == Direction.DOWNLOAD) space.admit(transfer, store::all, register) else register()

  fun cancel(transferId: String) {
    val transfer = requireKnown(transferId)
    if (transfer.state.isFinal) return
    background.cancel(transferId)
    val run = runs[transferId]
    if (run != null) {
      run.stop.stop(StopReason.Cancelled)
      return
    }
    endCancelled(transferId)
  }

  fun forget(transferId: String) {
    val transfer = requireKnown(transferId)
    if (!transfer.state.isFinal) {
      throw TransferFailure(TransferErrorCode.BAD_INPUT, "Transfer ${short(transferId)} is ${transfer.state.wire}; cancel it before forgetting it.")
    }
    releaseLeftovers(transfer)
    store.delete(transferId)
    gates.remove(transferId)
  }

  /** Every stored transfer; a run the process lost (it was killed) shows as paused. */
  fun list(): List<StoredTransfer> = store.all().map { transfer ->
    val lost = transfer.state == TransferState.RUNNING && !runs.containsKey(transfer.transferId) && !background.isScheduled(transfer.transferId)
    if (lost) store.update(transfer.transferId) { it.copy(state = TransferState.PAUSED) } ?: transfer else transfer
  }

  /** Android stopped the background run (network lost, quota, the person in Task Manager). */
  fun stopForSystem(transferId: String, reason: PauseReason) {
    runs[transferId]?.stop?.stop(StopReason.Paused(reason))
  }

  /**
   * Runs the transfer to its end, or until it is stopped, on the calling (background) thread.
   * Called by the job or the worker; every outcome is saved and reported before it returns.
   */
  fun runInBackground(transferId: String, network: Network?, progress: BackgroundProgress) {
    val stored = store.get(transferId) ?: return
    if (stored.state != TransferState.RUNNING && stored.state != TransferState.PAUSED) return
    val gate = gateFor(transferId)
    val client = pinnedClient(stored.address, stored.connections, network?.socketFactory)
    val api = AgentApi(client, stored.address, transferId)
    val stop = StopSignal {
      api.cancelAll()
      gate.wake()
    }
    if (runs.putIfAbsent(transferId, ActiveRun(stop)) != null) return
    try {
      val transfer = store.update(transferId) { it.copy(state = TransferState.RUNNING) } ?: return
      val hooks = PersistingHooks(transfer, progress)
      val runner = TransferRunner(transfer, api, gate, stop, hooks)
      when (transfer.direction) {
        Direction.UPLOAD -> runUpload(transfer, runner)
        Direction.DOWNLOAD -> runDownload(transfer, api, gate, stop, hooks)
      }
    } catch (stopped: RunStopped) {
      endStopped(transferId, stopped.reason)
    } catch (failure: TransferFailure) {
      endFailed(transferId, failure.code, failure.message.orEmpty())
    } catch (bug: Exception) {
      // Only the class: messages can carry file paths or URIs.
      Log.e(TAG, "transfer ${short(transferId)} crashed: ${bug.javaClass.name}")
      endFailed(transferId, TransferErrorCode.INTERNAL, TransferRunner.messageFor(TransferErrorCode.INTERNAL))
    } finally {
      runs.remove(transferId)
      meters.remove(transferId)
      client.dispatcher.executorService.shutdown()
      client.connectionPool.evictAll()
    }
  }

  private fun runUpload(transfer: StoredTransfer, runner: TransferRunner) {
    val savedAs = uploads.open(transfer.transferId, Uri.parse(transfer.sourceUri), transfer.size).use(runner::upload)
    endDone(transfer.transferId, savedUri = null, savedName = savedAs)
  }

  private fun runDownload(stored: StoredTransfer, api: AgentApi, gate: TokenGate, stop: StopSignal, hooks: PersistingHooks) {
    val (transfer, target) = openDownloadTarget(stored)
    target.use { TransferRunner(transfer, api, gate, stop, hooks).download(it) }
    val saved = saver.publish(checkNotNull(transfer.targetUri) { "a download target was just opened" }, transfer.name)
    endDone(transfer.transferId, savedUri = saved.uri, savedName = saved.name)
  }

  /** The pending item to write into; a new one (and a fresh start) if the old one expired or was deleted. */
  private fun openDownloadTarget(stored: StoredTransfer): Pair<StoredTransfer, ByteTarget> {
    stored.targetUri?.let { uri -> saver.openTarget(uri)?.let { return stored to it } }
    val fresh = store.update(stored.transferId) {
      it.copy(targetUri = saver.createPending(it.transferId, it.name), chunkSha256 = emptyMap(), bytesDone = 0)
    } ?: throw TransferFailure(TransferErrorCode.UNKNOWN_TRANSFER, "Transfer ${short(stored.transferId)} was forgotten while it ran.")
    val target = saver.openTarget(checkNotNull(fresh.targetUri) { "a download target was just created" })
      ?: throw TransferFailure(TransferErrorCode.INTERNAL, "Could not open the new file in Downloads. Try again.")
    return fresh to target
  }

  private fun startNew(request: TransferStart) {
    val transfer = StoredTransfer(
      transferId = request.transferId,
      direction = request.direction,
      name = request.name,
      size = request.size,
      chunkSize = request.chunkSize,
      connections = request.connections,
      host = request.address.host,
      port = request.address.port,
      spkiSha256 = request.address.spkiSha256Hex,
      state = TransferState.RUNNING,
      sourceUri = request.sourceUri,
    )
    if (request.direction == Direction.UPLOAD) checkUploadSource(request)
    admitIfDownload(transfer) { register(transfer, request.token) }
  }

  /** Saves a new transfer and schedules its run; on a refusal nothing of it is left. */
  private fun register(transfer: StoredTransfer, token: String) {
    gateFor(transfer.transferId).provide(token)
    val saved = store.put(transfer.copy(holdsReadGrant = grants.keep(transfer.sourceUri)))
    try {
      background.schedule(saved)
    } catch (refused: TransferFailure) {
      grants.release(saved, store.all())
      store.delete(saved.transferId)
      gates.remove(saved.transferId)
      throw refused
    }
  }

  /** Fails at once if the file is unreadable or its size is not what JavaScript offered. */
  private fun checkUploadSource(request: TransferStart) {
    val size = uploads.sizeOf(Uri.parse(request.sourceUri))
    if (size >= 0 && size != request.size) {
      throw TransferFailure(TransferErrorCode.BAD_INPUT, "The file is $size bytes, not the ${request.size} offered.")
    }
  }

  private fun schedule(transfer: StoredTransfer, revertTo: TransferState) {
    store.put(transfer.copy(state = TransferState.RUNNING))
    try {
      background.schedule(transfer)
    } catch (refused: TransferFailure) {
      store.update(transfer.transferId) { it.copy(state = revertTo) }
      throw refused
    }
  }

  private fun endDone(transferId: String, savedUri: String?, savedName: String?) {
    val transfer = store.update(transferId) {
      it.copy(state = TransferState.DONE, bytesDone = it.size, savedUri = savedUri, savedName = savedName, chunkSha256 = emptyMap(), targetUri = null)
    } ?: return
    releaseLeftovers(transfer)
    store.update(transferId) { it.copy(holdsReadGrant = false) }
    gates.remove(transferId)
    events?.done(transferId, transfer.size, savedUri, savedName)
  }

  private fun endFailed(transferId: String, code: TransferErrorCode, message: String) {
    store.update(transferId) { it.copy(state = TransferState.FAILED, error = code) }
    Log.w(TAG, "transfer ${short(transferId)} failed: ${code.wire}")
    events?.failed(transferId, code, message)
  }

  private fun endStopped(transferId: String, reason: StopReason) {
    when (reason) {
      is StopReason.Paused -> {
        store.update(transferId) { it.copy(state = TransferState.PAUSED) }
        events?.paused(transferId, reason.reason)
      }
      StopReason.Cancelled -> endCancelled(transferId)
      StopReason.TokenTimedOut -> store.update(transferId) { it.copy(state = TransferState.WAITING_TOKEN) }
    }
  }

  private fun endCancelled(transferId: String) {
    val before = store.get(transferId) ?: return
    releaseLeftovers(before)
    store.update(transferId) { it.copy(state = TransferState.CANCELLED, chunkSha256 = emptyMap(), targetUri = null, holdsReadGrant = false) }
    gates.remove(transferId)
    notifications.cancel(transferId)
    events?.cancelled(transferId)
  }

  /** Deletes a partial download and a staged upload copy, and lets go of the source's read grant. */
  private fun releaseLeftovers(transfer: StoredTransfer) {
    transfer.targetUri?.let(saver::discard)
    uploads.discardStaged(transfer.transferId)
    grants.release(transfer, store.all())
  }

  private fun requireKnown(transferId: String): StoredTransfer =
    store.get(transferId) ?: throw TransferFailure(TransferErrorCode.UNKNOWN_TRANSFER, "No transfer ${short(transferId)} on this phone.")

  private fun gateFor(transferId: String): TokenGate = gates.getOrPut(transferId) {
    TokenGate(null) { onNeedsToken(transferId) }
  }

  private fun onNeedsToken(transferId: String) {
    store.update(transferId) { it.copy(state = TransferState.WAITING_TOKEN) }
    events?.needsToken(transferId)
  }

  /** Saves each chunk as it completes and reports throttled progress to JavaScript and the notification. */
  private inner class PersistingHooks(private val transfer: StoredTransfer, private val progress: BackgroundProgress) : RunHooks {
    private val plan = transfer.plan
    private val meter = meters.getOrPut(transfer.transferId) { ProgressMeter() }

    override fun onProgress(bytesDone: Long) {
      val now = SystemClock.elapsedRealtime()
      if (!meter.record(now, bytesDone)) return
      events?.progress(transfer.transferId, bytesDone, transfer.size, meter.bytesPerSecond())
      val last = notifiedAt[transfer.transferId] ?: 0L
      if (now - last >= NOTIFICATION_EVERY_MS) {
        notifiedAt[transfer.transferId] = now
        val waiting = store.get(transfer.transferId)?.state == TransferState.WAITING_TOKEN
        progress.onProgress(transfer, bytesDone, waiting)
      }
    }

    override fun onChunkDone(index: Int, sha256: String) {
      store.update(transfer.transferId) {
        val chunks = it.chunkSha256 + (index to sha256)
        it.copy(chunkSha256 = chunks, bytesDone = plan.bytesIn(chunks.keys))
      }
    }

    override fun onChunksReset(indices: List<Int>) {
      store.update(transfer.transferId) {
        val chunks = it.chunkSha256 - indices.toSet()
        it.copy(chunkSha256 = chunks, bytesDone = plan.bytesIn(chunks.keys))
      }
    }
  }

  companion object {
    @Volatile private var instance: TransferManager? = null

    fun get(context: Context): TransferManager = instance ?: synchronized(this) {
      instance ?: context.applicationContext.let { app ->
        TransferManager(app, TransferStore(File(app.filesDir, "authdeck-transfer")), backgroundRunnerFor(app))
      }.also { instance = it }
    }

    /** Enough of an id to tell transfers apart in a log line. */
    fun short(transferId: String): String = transferId.take(8)
  }
}
