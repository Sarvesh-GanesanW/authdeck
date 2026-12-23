package dev.authdeck.transfer

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ClipData
import android.content.ComponentName
import android.content.Context
import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.os.PersistableBundle
import android.os.Process
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import java.util.concurrent.ExecutionException
import kotlin.concurrent.thread

private const val EXTRA_TRANSFER_ID = "transferId"
private const val TAG = "AuthdeckTransfer"

/** Runs a transfer outside the app's screens, so it keeps going when the person leaves the app. */
interface BackgroundRunner {
  /** Queues [transfer]; fails with `not_allowed` if Android refuses (the app is not on screen). */
  fun schedule(transfer: StoredTransfer)

  fun cancel(transferId: String)

  fun isScheduled(transferId: String): Boolean
}

fun backgroundRunnerFor(context: Context): BackgroundRunner =
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) UserInitiatedJobs(context) else ForegroundWorkers(context)

/**
 * Android 14+: one user-initiated data transfer job per transfer (docs/file-transfer.md, "Running
 * in the background"). It needs a network but not internet, so a Wi-Fi without internet counts.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
private class UserInitiatedJobs(private val context: Context) : BackgroundRunner {
  private val scheduler = context.getSystemService(JobScheduler::class.java)

  override fun schedule(transfer: StoredTransfer) {
    val (jobInfo, attachedGrant) = buildJobInfo(transfer, attachReadGrant = true)
    val result = try {
      try {
        scheduler.schedule(jobInfo)
      } catch (denied: SecurityException) {
        if (!attachedGrant) throw denied
        Log.w(TAG, "job read grant was refused; scheduling without clipData: ${denied.javaClass.name}")
        scheduler.schedule(buildJobInfo(transfer, attachReadGrant = false).first)
      }
    } catch (refused: RuntimeException) {
      throw TransferFailure(TransferErrorCode.NOT_ALLOWED, "Android only starts a transfer while AuthDeck is on screen. Open AuthDeck and try again.", refused)
    }
    if (result != JobScheduler.RESULT_SUCCESS) {
      throw TransferFailure(TransferErrorCode.NOT_ALLOWED, "Android would not start the transfer. Open AuthDeck and try again.")
    }
  }

  private fun buildJobInfo(transfer: StoredTransfer, attachReadGrant: Boolean): Pair<JobInfo, Boolean> {
    val anyNetwork = NetworkRequest.Builder().removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()
    val remaining = (transfer.size - transfer.bytesDone).coerceAtLeast(0)
    val builder = JobInfo.Builder(jobIdFor(transfer.transferId), ComponentName(context, TransferJobService::class.java))
      .setUserInitiated(true)
      .setRequiredNetwork(anyNetwork)
      .setExtras(PersistableBundle().apply { putString(EXTRA_TRANSFER_ID, transfer.transferId) })
    var attachedGrant = false
    if (transfer.direction == Direction.UPLOAD) {
      builder.setEstimatedNetworkBytes(JobInfo.NETWORK_BYTES_UNKNOWN.toLong(), remaining)
      // The job holds the read grant of a shared file even after the share screen closes.
      if (attachReadGrant) {
        transfer.sourceUri?.let(Uri::parse)?.takeIf { it.scheme == "content" && holdsRead(it) }?.let { source ->
          builder.setClipData(ClipData.newRawUri(transfer.name, source), Intent.FLAG_GRANT_READ_URI_PERMISSION)
          attachedGrant = true
        }
      }
    } else {
      builder.setEstimatedNetworkBytes(remaining, JobInfo.NETWORK_BYTES_UNKNOWN.toLong())
    }
    if (remaining > 0) builder.setMinimumNetworkChunkBytes(minOf(transfer.chunkSize.toLong(), remaining))
    return builder.build() to attachedGrant
  }

  private fun holdsRead(uri: Uri): Boolean =
    context.checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) ==
      PackageManager.PERMISSION_GRANTED

  override fun cancel(transferId: String) = scheduler.cancel(jobIdFor(transferId))

  override fun isScheduled(transferId: String): Boolean = scheduler.getPendingJob(jobIdFor(transferId)) != null
}

/** Android 13 and older have no user-initiated jobs: WorkManager runs the transfer as a foreground worker. */
private class ForegroundWorkers(private val context: Context) : BackgroundRunner {
  private val workManager get() = WorkManager.getInstance(context)

  override fun schedule(transfer: StoredTransfer) {
    val request = OneTimeWorkRequestBuilder<TransferWorker>()
      .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
      .setInputData(workDataOf(EXTRA_TRANSFER_ID to transfer.transferId))
      .build()
    workManager.enqueueUniqueWork(workName(transfer.transferId), ExistingWorkPolicy.REPLACE, request)
  }

  override fun cancel(transferId: String) {
    workManager.cancelUniqueWork(workName(transferId))
  }

  override fun isScheduled(transferId: String): Boolean =
    workManager.getWorkInfosForUniqueWork(workName(transferId)).get().any { !it.state.isFinished }

  private fun workName(transferId: String) = "authdeck-transfer-$transferId"
}

/** Maps why Android stopped a job to the contract's pause reason; null when the stop was ours or the person's. */
fun pauseReasonForStop(stopReason: Int): PauseReason? = when (stopReason) {
  JobParameters.STOP_REASON_CANCELLED_BY_APP -> null
  JobParameters.STOP_REASON_USER -> PauseReason.PERSON
  JobParameters.STOP_REASON_CONSTRAINT_CONNECTIVITY -> PauseReason.NETWORK
  else -> PauseReason.BACKGROUND_LIMIT
}

/**
 * The log line for a job Android stopped: only the raw stop reason and the transfer's state, so
 * tests can read why with logcat while nothing about the file, the computer or a token leaves.
 */
fun jobStopLogLine(stopReason: Int, state: TransferState?): String =
  "job stopped: stopReason=$stopReason state=${state?.wire ?: "unknown"}"

/** The user-initiated data transfer job: shows the notification at once, then runs the chunk loop on its own thread. */
class TransferJobService : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    val transferId = params.extras.getString(EXTRA_TRANSFER_ID) ?: return false
    val manager = TransferManager.get(this)
    val transfer = manager.storedTransfer(transferId) ?: return false
    val notifications = TransferNotifications(this)
    // Within 10 s of the start, or the system calls it an ANR.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      setNotification(params, notifications.idFor(transferId), notifications.progress(transfer, transfer.bytesDone), JOB_END_NOTIFICATION_POLICY_REMOVE)
    }
    thread(name = "authdeck-transfer-job") {
      val reschedule = manager.runInBackground(transferId, params.network, JobProgress(params))
      jobFinished(params, reschedule)
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    val transferId = params.extras.getString(EXTRA_TRANSFER_ID) ?: return false
    val manager = TransferManager.get(this)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      Log.i(TAG, jobStopLogLine(params.stopReason, manager.storedTransfer(transferId)?.state))
    }
    val reason = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) pauseReasonForStop(params.stopReason) else PauseReason.BACKGROUND_LIMIT
    reason?.let { manager.stopForSystem(transferId, it) }
    // Android runs the job again once the network or the system allows; a pause by the person stays paused.
    return reason == PauseReason.NETWORK || reason == PauseReason.BACKGROUND_LIMIT
  }

  private inner class JobProgress(private val params: JobParameters) : BackgroundProgress {
    private val notifications = TransferNotifications(this@TransferJobService)

    override fun onProgress(transfer: StoredTransfer, bytesDone: Long, waitingForComputer: Boolean) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) return
      setNotification(params, notifications.idFor(transfer.transferId), notifications.progress(transfer, bytesDone, waitingForComputer), JOB_END_NOTIFICATION_POLICY_REMOVE)
      if (transfer.direction == Direction.UPLOAD) {
        updateTransferredNetworkBytes(params, 0, bytesDone)
      } else {
        updateTransferredNetworkBytes(params, bytesDone, 0)
      }
    }
  }
}

/**
 * The WorkManager fallback below Android 14: a foreground worker with the same notification.
 *
 * WorkManager holds a wake lock for foreground workers, and the app may block WAKE_LOCK
 * (`blockedPermissions` in app.json). Without it the worker runs as a plain background job:
 * Android stops it after about 10 minutes, WorkManager runs it again, and it resumes from the
 * saved chunks.
 */
class TransferWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  private val transferId = params.inputData.getString(EXTRA_TRANSFER_ID)
  private val canRunInForeground =
    context.checkSelfPermission(Manifest.permission.WAKE_LOCK) == PackageManager.PERMISSION_GRANTED

  override fun doWork(): Result {
    val id = transferId ?: return Result.failure()
    val manager = TransferManager.get(applicationContext)
    val transfer = manager.storedTransfer(id) ?: return Result.failure()
    val notifications = TransferNotifications(applicationContext)
    val initialInfo = foregroundInfo(notifications, transfer, transfer.bytesDone)
    var inForeground = false
    if (canRunInForeground) {
      inForeground = try {
        setForegroundAsync(initialInfo).get()
        true
      } catch (notAllowed: IllegalStateException) {
        Log.w(TAG, "foreground service not allowed; running as plain worker")
        false
      } catch (failed: ExecutionException) {
        Log.w(TAG, "foreground service failed to start; running as plain worker")
        false
      } catch (interrupted: InterruptedException) {
        Thread.currentThread().interrupt()
        return Result.success()
      }
    }
    if (!inForeground) notifications.show(id, initialInfo.notification)
    val reschedule = manager.runInBackground(id, null, object : BackgroundProgress {
      override fun onProgress(transfer: StoredTransfer, bytesDone: Long, waitingForComputer: Boolean) {
        val info = foregroundInfo(notifications, transfer, bytesDone, waitingForComputer)
        if (inForeground) {
          runCatching { setForegroundAsync(info) }
        } else {
          notifications.show(transfer.transferId, info.notification)
        }
      }
    })
    if (!inForeground) notifications.cancel(id)
    return if (reschedule) Result.retry() else Result.success()
  }

  override fun onStopped() {
    val id = transferId ?: return
    val reason = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) pauseReasonForStop(stopReason) else PauseReason.BACKGROUND_LIMIT
    reason?.let { TransferManager.get(applicationContext).stopForSystem(id, it) }
  }

  /**
   * No foreground service type: this path only runs below Android 14, where none is required,
   * so the app does not declare a dataSync service it would have to justify on Android 14+.
   */
  private fun foregroundInfo(notifications: TransferNotifications, transfer: StoredTransfer, bytesDone: Long, waiting: Boolean = false) =
    ForegroundInfo(notifications.idFor(transfer.transferId), notifications.progress(transfer, bytesDone, waiting))
}

/** How a background run shows its progress (the job's or the worker's notification). */
interface BackgroundProgress {
  fun onProgress(transfer: StoredTransfer, bytesDone: Long, waitingForComputer: Boolean)
}
