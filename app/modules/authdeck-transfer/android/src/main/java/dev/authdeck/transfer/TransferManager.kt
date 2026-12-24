package dev.authdeck.transfer

import android.content.Context
import android.net.Network
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient

private const val TAG = "AuthdeckTransfer"

/** How often a running transfer refreshes its notification. */
private const val NOTIFICATION_EVERY_MS = 1_000L

/** How long a rescheduled job waits for a previous unwinding run before asking Android to retry. */
private const val UNWIND_WAIT_MS = 5_000L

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

private data class PendingResume(val token: String?, val endpoint: AgentAddress?)

/** The bookkeeping for a run in this process. */
private class ActiveRun {
  val finished = CountDownLatch(1)
  @Volatile var currentApi: AgentApi? = null
  @Volatile var onStopCallback: (() -> Unit)? = null
  val stop: StopSignal = StopSignal { onStopCallback?.invoke() }
}

private sealed interface RunOutcome {
  data class Done(val savedUri: String?, val savedName: String?) : RunOutcome
  data class Failed(val code: TransferErrorCode, val message: String) : RunOutcome
  data class Stopped(val reason: StopReason) : RunOutcome
  data object Skipped : RunOutcome
}

private sealed interface ClaimResult {
  data class Claimed(val run: ActiveRun) : ClaimResult
  data object Skip : ClaimResult
  data object Reschedule : ClaimResult
}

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

  private val runLock = Any()
  private val gates = ConcurrentHashMap<String, TokenGate>()
  private val runs = HashMap<String, ActiveRun>()
  private val pendingForget = HashSet<String>()
  private val pendingResume = HashMap<String, PendingResume>()
  private val userPaused = HashSet<String>()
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
    store.update(request.transferId) { it.copy(connections = request.connections, error = null) }
    resume(request.transferId, request.token, request.address)
  }

  fun provideToken(transferId: String, token: String, endpoint: AgentAddress? = null) {
    val handledByActiveRun = synchronized(runLock) {
      val current = requireKnownLocked(transferId)
      if (current.state.isFinal) return
      val run = runs[transferId]
      if (run != null) {
        if (run.stop.reason == StopReason.Cancelled) return
        userPaused.remove(transferId)
        val endpointChanged = endpoint != null && endpoint != current.address
        if (endpoint != null) persistEndpoint(transferId, endpoint)
        gateFor(transferId).provide(token)
        if (run.stop.isStopped) {
          if (run.stop.reason != StopReason.EndpointChanged) {
            val prior = pendingResume[transferId]
            pendingResume[transferId] = PendingResume(token = token, endpoint = endpoint ?: prior?.endpoint)
          }
        } else {
          store.update(transferId) { it.copy(state = TransferState.RUNNING) }
          if (endpointChanged) run.stop.stop(StopReason.EndpointChanged)
        }
        true
      } else {
        if (current.state == TransferState.WAITING_TOKEN) userPaused.remove(transferId)
        false
      }
    }
    if (handledByActiveRun) return

    val transfer = store.get(transferId) ?: return
    if (transfer.state.isFinal) return
    val updated = if (endpoint != null) persistEndpoint(transferId, endpoint) ?: return else transfer
    gateFor(transferId).provide(token)
    if (updated.state == TransferState.WAITING_TOKEN) {
      admitIfDownload(updated) { schedule(updated, revertTo = TransferState.WAITING_TOKEN) }
    }
  }

  fun pause(transferId: String) {
    val emitPaused = synchronized(runLock) {
      val transfer = requireKnownLocked(transferId)
      if (transfer.state.isFinal) return
      pendingResume.remove(transferId)
      userPaused.add(transferId)
      val run = runs[transferId]
      if (run != null) {
        // Stop before cancelling background work so WorkManager onStopped() on API < 31 sees PERSON.
        run.stop.stop(StopReason.Paused(PauseReason.PERSON))
        false
      } else if (transfer.state != TransferState.PAUSED) {
        store.update(transferId) { it.copy(state = TransferState.PAUSED) }
        true
      } else {
        false
      }
    }
    // Also when already paused: Android may have queued the job again after stopping it.
    background.cancel(transferId)
    if (emitPaused) events?.paused(transferId, PauseReason.PERSON)
  }

  fun resume(transferId: String, token: String?, endpoint: AgentAddress? = null) {
    val handledByActiveRun = synchronized(runLock) {
      val current = requireKnownLocked(transferId)
      if (current.state == TransferState.DONE || current.state == TransferState.CANCELLED) {
        throw TransferFailure(TransferErrorCode.BAD_INPUT, "Transfer ${short(transferId)} already ${current.state.wire}.")
      }
      val run = runs[transferId]
      if (run != null) {
        if (run.stop.reason == StopReason.Cancelled) {
          throw TransferFailure(TransferErrorCode.BAD_INPUT, "Transfer ${short(transferId)} already cancelled.")
        }
        userPaused.remove(transferId)
        val endpointChanged = endpoint != null && endpoint != current.address
        if (endpoint != null) persistEndpoint(transferId, endpoint, clearError = true)
        token?.let { gateFor(transferId).provide(it) }
        if (run.stop.isStopped) {
          if (run.stop.reason != StopReason.EndpointChanged) {
            val prior = pendingResume[transferId]
            pendingResume[transferId] = PendingResume(token = token ?: prior?.token, endpoint = endpoint ?: prior?.endpoint)
          }
        } else {
          if (gateFor(transferId).hasToken) {
            store.update(transferId) { it.copy(state = TransferState.RUNNING, error = null) }
          }
          if (endpointChanged) run.stop.stop(StopReason.EndpointChanged)
        }
        true
      } else {
        userPaused.remove(transferId)
        false
      }
    }
    if (handledByActiveRun) return

    val current = store.get(transferId)
      ?: throw TransferFailure(TransferErrorCode.UNKNOWN_TRANSFER, "No transfer ${short(transferId)} on this phone.")
    if (current.state == TransferState.DONE || current.state == TransferState.CANCELLED) {
      throw TransferFailure(TransferErrorCode.BAD_INPUT, "Transfer ${short(transferId)} already ${current.state.wire}.")
    }
    val updated = if (endpoint != null) persistEndpoint(transferId, endpoint) ?: return else current
    token?.let { gateFor(transferId).provide(it) }
    if (!gateFor(transferId).hasToken) {
      admitIfDownload(updated) {
        store.update(transferId) { it.copy(state = TransferState.WAITING_TOKEN) }
        events?.needsToken(transferId)
      }
      return
    }
    if (updated.state == TransferState.RUNNING && background.isScheduled(transferId)) return
    admitIfDownload(updated) {
      schedule(updated.copy(error = null), revertTo = if (updated.state == TransferState.RUNNING) TransferState.PAUSED else updated.state)
    }
  }

  /**
   * Runs [register], which makes [transfer] an open download, only if the phone has room for it
   * and every other open download (see [DownloadSpace]). Uploads write nothing here.
   */
  private fun <T> admitIfDownload(transfer: StoredTransfer, register: () -> T): T =
    if (transfer.direction == Direction.DOWNLOAD) space.admit(transfer, store::all, register) else register()

  fun cancel(transferId: String) {
    val cancelledOffline = synchronized(runLock) {
      val transfer = requireKnownLocked(transferId)
      if (transfer.state.isFinal) return
      pendingResume.remove(transferId)
      userPaused.remove(transferId)
      val run = runs[transferId]
      if (run != null) {
        // Mark cancel intent synchronously BEFORE cancelling background work so WorkManager
        // onStopped() on API < 31 cannot turn a cancel into PauseReason.BACKGROUND_LIMIT.
        run.stop.stop(StopReason.Cancelled)
        null
      } else {
        store.update(transferId) {
          it.copy(state = TransferState.CANCELLED, chunkSha256 = emptyMap(), targetUri = null, holdsReadGrant = false)
        }
        gates.remove(transferId)
        transfer
      }
    }
    background.cancel(transferId)
    if (cancelledOffline == null) return
    releaseLeftovers(cancelledOffline)
    notifications.cancel(transferId)
    events?.cancelled(transferId)
  }

  fun forget(transferId: String) {
    val toRelease = synchronized(runLock) {
      if (transferId in pendingForget) return
      val run = runs[transferId]
      if (run != null) {
        if (run.stop.reason == StopReason.Cancelled) {
          pendingForget.add(transferId)
          userPaused.remove(transferId)
          return
        }
        val state = store.get(transferId)?.state ?: TransferState.RUNNING
        throw TransferFailure(TransferErrorCode.BAD_INPUT, "Transfer ${short(transferId)} is ${state.wire}; cancel it before forgetting it.")
      }
      val transfer = requireKnownLocked(transferId)
      if (!transfer.state.isFinal) {
        throw TransferFailure(TransferErrorCode.BAD_INPUT, "Transfer ${short(transferId)} is ${transfer.state.wire}; cancel it before forgetting it.")
      }
      userPaused.remove(transferId)
      store.delete(transferId)
      gates.remove(transferId)
      transfer
    }
    releaseLeftovers(toRelease)
  }

  /** Deletes staged shared-inbox copies the user dismissed without starting an upload. */
  fun dismissShared(uris: List<String>) {
    val inUse = store.all()
      .filter { it.state != TransferState.DONE && it.state != TransferState.CANCELLED }
      .mapNotNull { it.sourceUri }
      .toSet()
    sharedInbox.dismiss(uris.filterNot { it in inUse })
  }

  /** Every stored transfer; a run the process lost (it was killed) shows as paused, or done if its file was saved by then. */
  fun list(): List<StoredTransfer> {
    val forgotten = synchronized(runLock) { pendingForget.toSet() }
    return store.all()
      .filterNot { it.transferId in forgotten }
      .map { transfer ->
        val runningInProcess = synchronized(runLock) { runs.containsKey(transfer.transferId) }
        val lost = transfer.state == TransferState.RUNNING && !runningInProcess && !background.isScheduled(transfer.transferId)
        val state = if (transfer.saved == null) TransferState.PAUSED else TransferState.DONE
        if (lost) store.update(transfer.transferId) { it.copy(state = state) } ?: transfer else transfer
      }
  }

  /** Android stopped the background run (network lost, quota, the person in Task Manager). */
  fun stopForSystem(transferId: String, reason: PauseReason) {
    synchronized(runLock) { runs[transferId] }?.stop?.stop(StopReason.Paused(reason))
  }

  /**
   * Runs the transfer to its end, or until it is stopped, on the calling (background) thread.
   * Called by the job or the worker; every outcome is saved and reported before it returns.
   * Returns `true` if a previous run for this transfer is still unwinding and the caller should
   * ask Android to reschedule.
   */
  fun runInBackground(transferId: String, network: Network?, progress: BackgroundProgress): Boolean {
    val run = when (val claimed = claimRun(transferId)) {
      is ClaimResult.Claimed -> claimed.run
      ClaimResult.Skip -> return false
      ClaimResult.Reschedule -> return true
    }
    val gate = gateFor(transferId)
    run.onStopCallback = {
      run.currentApi?.cancelAll()
      gate.wake()
    }
    var outcome: RunOutcome = RunOutcome.Skipped
    var client: OkHttpClient? = null
    try {
      while (true) {
        val transfer = store.update(transferId) { it.copy(state = TransferState.RUNNING) } ?: break
        val newClient = pinnedClient(transfer.address, transfer.connections, network?.socketFactory)
        val api = AgentApi(newClient, transfer.address, transferId)
        client = newClient
        run.currentApi = api
        if (run.stop.isStopped) api.cancelAll()
        val hooks = PersistingHooks(transfer, progress, run.stop)
        val runner = TransferRunner(transfer, api, gate, run.stop, hooks)
        try {
          outcome = when (transfer.direction) {
            Direction.UPLOAD -> {
              val savedAs = uploads.open(transfer.transferId, Uri.parse(transfer.sourceUri), transfer.size).use(runner::upload)
              RunOutcome.Done(savedUri = null, savedName = savedAs)
            }
            Direction.DOWNLOAD -> {
              val saved = transfer.saved ?: receive(transfer) { TransferRunner(it, api, gate, run.stop, hooks) }
              RunOutcome.Done(savedUri = saved.uri, savedName = saved.name)
            }
          }
          break
        } catch (stopped: RunStopped) {
          val reason = run.stop.reason ?: stopped.reason
          if (reason == StopReason.EndpointChanged && run.stop.clearEndpointChange()) {
            continue
          }
          outcome = RunOutcome.Stopped(run.stop.reason ?: reason)
          break
        } finally {
          run.currentApi = null
          closeClient(client)
          client = null
        }
      }
    } catch (failure: TransferFailure) {
      outcome = if (run.stop.reason == StopReason.Cancelled) {
        RunOutcome.Stopped(StopReason.Cancelled)
      } else {
        RunOutcome.Failed(failure.code, failure.message.orEmpty())
      }
    } catch (bug: Exception) {
      // Only the class: messages can carry file paths or URIs.
      Log.e(TAG, "transfer ${short(transferId)} crashed: ${bug.javaClass.name}")
      outcome = if (run.stop.reason == StopReason.Cancelled) {
        RunOutcome.Stopped(StopReason.Cancelled)
      } else {
        RunOutcome.Failed(TransferErrorCode.INTERNAL, TransferRunner.messageFor(TransferErrorCode.INTERNAL))
      }
    } finally {
      meters.remove(transferId)
      notifiedAt.remove(transferId)
      gate.resetPrompt()
      finishRun(transferId, run, outcome)
    }
    return false
  }

  private fun claimRun(transferId: String): ClaimResult {
    val deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(UNWIND_WAIT_MS)
    while (true) {
      var waitFor: ActiveRun? = null
      synchronized(runLock) {
        if (transferId in pendingForget || transferId in userPaused) return ClaimResult.Skip
        val existing = runs[transferId]
        if (existing != null) {
          if (!existing.stop.isStopped || existing.stop.reason == StopReason.Cancelled) {
            return ClaimResult.Skip
          }
          waitFor = existing
        } else {
          val stored = store.get(transferId) ?: return ClaimResult.Skip
          if (stored.state != TransferState.RUNNING && stored.state != TransferState.PAUSED) {
            return ClaimResult.Skip
          }
          val run = ActiveRun()
          runs[transferId] = run
          return ClaimResult.Claimed(run)
        }
      }
      val leftNs = deadlineNs - System.nanoTime()
      if (leftNs <= 0) return ClaimResult.Reschedule
      val completed = try {
        waitFor!!.finished.await(leftNs, TimeUnit.NANOSECONDS)
      } catch (interrupted: InterruptedException) {
        Thread.currentThread().interrupt()
        return ClaimResult.Reschedule
      }
      if (!completed) return ClaimResult.Reschedule
    }
  }

  private fun finishRun(transferId: String, run: ActiveRun, initialOutcome: RunOutcome) {
    var leftoverToRelease: StoredTransfer? = null
    var emitAction: (() -> Unit)? = null
    var resumeIntent: PendingResume? = null

    synchronized(runLock) {
      val finalOutcome = if (run.stop.reason == StopReason.Cancelled && initialOutcome !is RunOutcome.Done) {
        RunOutcome.Stopped(StopReason.Cancelled)
      } else {
        initialOutcome
      }
      val shouldForget = pendingForget.remove(transferId)
      val pending = pendingResume.remove(transferId)

      when (finalOutcome) {
        is RunOutcome.Done -> {
          val before = store.get(transferId)
          if (before != null) {
            // targetUri was just published as the finished download, so never discard it here.
            leftoverToRelease = before.copy(targetUri = null)
            if (shouldForget) {
              store.delete(transferId)
            } else {
              store.update(transferId) {
                it.copy(
                  state = TransferState.DONE,
                  bytesDone = it.size,
                  savedUri = finalOutcome.savedUri,
                  savedName = finalOutcome.savedName,
                  chunkSha256 = emptyMap(),
                  targetUri = null,
                  holdsReadGrant = false,
                )
              }
            }
            gates.remove(transferId)
            emitAction = { events?.done(transferId, before.size, finalOutcome.savedUri, finalOutcome.savedName) }
          }
        }
        is RunOutcome.Failed -> {
          val before = store.get(transferId)
          if (before != null) {
            if (shouldForget) {
              leftoverToRelease = before
              store.delete(transferId)
              gates.remove(transferId)
            } else {
              store.update(transferId) { it.copy(state = TransferState.FAILED, error = finalOutcome.code) }
            }
            Log.w(TAG, "transfer ${short(transferId)} failed: ${finalOutcome.code.wire}")
            emitAction = { events?.failed(transferId, finalOutcome.code, finalOutcome.message) }
          }
        }
        is RunOutcome.Stopped -> {
          if (finalOutcome.reason == StopReason.Cancelled) {
            val before = store.get(transferId)
            if (before != null) {
              leftoverToRelease = before
              if (shouldForget) {
                store.delete(transferId)
              } else {
                store.update(transferId) {
                  it.copy(state = TransferState.CANCELLED, chunkSha256 = emptyMap(), targetUri = null, holdsReadGrant = false)
                }
              }
              gates.remove(transferId)
              emitAction = {
                notifications.cancel(transferId)
                events?.cancelled(transferId)
              }
            }
          } else if (pending != null && !shouldForget) {
            val stoppedState = if (finalOutcome.reason == StopReason.TokenTimedOut) {
              TransferState.WAITING_TOKEN
            } else {
              TransferState.PAUSED
            }
            store.update(transferId) { it.copy(state = stoppedState) }
            resumeIntent = pending
          } else {
            when (val reason = finalOutcome.reason) {
              is StopReason.Paused -> {
                store.update(transferId) { it.copy(state = TransferState.PAUSED) }
                emitAction = { events?.paused(transferId, reason.reason) }
              }
              StopReason.TokenTimedOut -> {
                store.update(transferId) { it.copy(state = TransferState.WAITING_TOKEN) }
              }
              StopReason.EndpointChanged -> {
                store.update(transferId) { it.copy(state = TransferState.PAUSED) }
                emitAction = { events?.paused(transferId, PauseReason.BACKGROUND_LIMIT) }
              }
              StopReason.Cancelled -> Unit
            }
          }
        }
        RunOutcome.Skipped -> Unit
      }

      runs.remove(transferId)
      run.finished.countDown()
    }

    leftoverToRelease?.let(::releaseLeftovers)
    emitAction?.invoke()
    resumeIntent?.let { executePendingResume(transferId, it) }
  }

  private fun executePendingResume(transferId: String, intent: PendingResume) {
    if (synchronized(runLock) { runs.containsKey(transferId) || transferId in pendingForget || transferId in userPaused }) return
    val current = store.get(transferId) ?: return
    if (current.state == TransferState.DONE || current.state == TransferState.CANCELLED) return
    val updated = if (intent.endpoint != null) {
      persistEndpoint(transferId, intent.endpoint, clearError = true) ?: return
    } else {
      store.update(transferId) { it.copy(error = null) } ?: return
    }
    intent.token?.let { gateFor(transferId).provide(it) }
    try {
      if (!gateFor(transferId).hasToken) {
        admitIfDownload(updated) {
          store.update(transferId) { it.copy(state = TransferState.WAITING_TOKEN) }
          events?.needsToken(transferId)
        }
        return
      }
      admitIfDownload(updated) {
        schedule(updated, revertTo = TransferState.PAUSED)
      }
    } catch (failure: TransferFailure) {
      if (failure.code == TransferErrorCode.INSUFFICIENT_SPACE) {
        store.update(transferId) { it.copy(state = TransferState.FAILED, error = failure.code) }
        Log.w(TAG, "transfer ${short(transferId)} failed: ${failure.code.wire}")
        events?.failed(transferId, failure.code, failure.message.orEmpty())
      } else {
        store.update(transferId) { it.copy(state = TransferState.PAUSED) }
        events?.paused(transferId, PauseReason.BACKGROUND_LIMIT)
      }
    }
  }

  private fun persistEndpoint(transferId: String, endpoint: AgentAddress, clearError: Boolean = false): StoredTransfer? =
    store.update(transferId) {
      it.copy(
        host = endpoint.host,
        port = endpoint.port,
        spkiSha256 = endpoint.spkiSha256Hex,
        error = if (clearError) null else it.error,
      )
    }

  private fun closeClient(client: OkHttpClient?) {
    client ?: return
    client.dispatcher.executorService.shutdown()
    client.connectionPool.evictAll()
  }

  /** Runs a download into its pending item and returns where the finished file is. */
  private fun receive(transfer: StoredTransfer, runnerFor: (StoredTransfer) -> TransferRunner): SavedFile {
    val (active, target) = openDownloadTarget(transfer)
    var saved: SavedFile? = null
    target.use {
      runnerFor(active).download(target) {
        target.close()
        val file = saver.publish(checkNotNull(active.targetUri) { "a download target was just opened" }, active.name)
        // From here it is the person's file: no cancel deletes it, and no other run fetches it again.
        store.update(active.transferId) { stored -> stored.copy(targetUri = null, savedUri = file.uri, savedName = file.name) }
        saved = file
      }
    }
    return checkNotNull(saved) { "a download that ends was saved" }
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
    synchronized(runLock) { userPaused.remove(request.transferId) }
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

  /** Deletes a partial download, staged upload/shared copies, and lets go of the source's read grant. */
  private fun releaseLeftovers(transfer: StoredTransfer) {
    transfer.targetUri?.let(saver::discard)
    uploads.discardStaged(transfer.transferId)
    val remaining = store.all()
    grants.release(transfer, remaining)
    val sourceUri = transfer.sourceUri
    if (sourceUri != null && remaining.none {
        it.transferId != transfer.transferId &&
          it.state != TransferState.DONE &&
          it.state != TransferState.CANCELLED &&
          it.sourceUri == sourceUri
      }
    ) {
      sharedInbox.discardStaged(sourceUri)
    }
  }

  private fun requireKnownLocked(transferId: String): StoredTransfer {
    if (transferId in pendingForget) {
      throw TransferFailure(TransferErrorCode.UNKNOWN_TRANSFER, "No transfer ${short(transferId)} on this phone.")
    }
    return store.get(transferId)
      ?: throw TransferFailure(TransferErrorCode.UNKNOWN_TRANSFER, "No transfer ${short(transferId)} on this phone.")
  }

  private fun gateFor(transferId: String): TokenGate = gates.getOrPut(transferId) {
    TokenGate(null) { onNeedsToken(transferId) }
  }

  private fun onNeedsToken(transferId: String) {
    val stopping = synchronized(runLock) { runs[transferId]?.stop?.isStopped == true }
    if (stopping) return
    store.update(transferId) { it.copy(state = TransferState.WAITING_TOKEN) }
    events?.needsToken(transferId)
  }

  /** Saves each chunk as it completes and reports throttled progress to JavaScript and the notification. */
  private inner class PersistingHooks(
    private val transfer: StoredTransfer,
    private val progress: BackgroundProgress,
    private val stop: StopSignal,
  ) : RunHooks {
    private val plan = transfer.plan
    private val meter = meters.getOrPut(transfer.transferId) { ProgressMeter() }

    override fun onSourceChecked(modifiedAt: Long) {
      if (transfer.sourceModifiedAt != modifiedAt) store.update(transfer.transferId) { it.copy(sourceModifiedAt = modifiedAt) }
    }

    override fun onProgress(bytesDone: Long) {
      if (stop.isStopped) return
      val now = SystemClock.elapsedRealtime()
      if (!meter.record(now, bytesDone)) return
      if (stop.isStopped) return
      events?.progress(transfer.transferId, bytesDone, transfer.size, meter.bytesPerSecond())
      val last = notifiedAt[transfer.transferId] ?: 0L
      if (now - last >= NOTIFICATION_EVERY_MS) {
        notifiedAt[transfer.transferId] = now
        if (stop.isStopped) return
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
