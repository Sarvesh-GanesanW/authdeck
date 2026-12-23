package dev.authdeck.transfer

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat

private const val CHANNEL_ID = "authdeck-file-transfer"

/** Progress bars are 0..this; enough steps for a smooth bar without overflowing an Int on huge files. */
private const val PROGRESS_STEPS = 1000

/** The progress notification a running transfer shows, with Pause and Stop. */
class TransferNotifications(private val context: Context) {
  private val manager = context.getSystemService(NotificationManager::class.java)

  /** One notification per transfer, so parallel transfers each show their own. */
  fun idFor(transferId: String): Int = jobIdFor(transferId)

  fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(CHANNEL_ID, "File transfers", NotificationManager.IMPORTANCE_LOW).apply {
      description = "Files moving between this phone and your computer"
      setShowBadge(false)
    }
    manager.createNotificationChannel(channel)
  }

  fun progress(transfer: StoredTransfer, bytesDone: Long, waitingForComputer: Boolean = false): Notification {
    ensureChannel()
    val sending = transfer.direction == Direction.UPLOAD
    val title = if (sending) "Sending ${transfer.name}" else "Receiving ${transfer.name}"
    val text = if (waitingForComputer) "Waiting for the computer" else "${percent(bytesDone, transfer.size)} %"
    val done = if (transfer.size == 0L) PROGRESS_STEPS else (bytesDone * PROGRESS_STEPS / transfer.size).toInt()
    return NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(if (sending) android.R.drawable.stat_sys_upload else android.R.drawable.stat_sys_download)
      .setContentTitle(title)
      .setContentText(text)
      .setProgress(PROGRESS_STEPS, done, waitingForComputer)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setContentIntent(openAppIntent())
      .addAction(0, "Pause", actionIntent(TransferActionReceiver.ACTION_PAUSE, transfer.transferId))
      .addAction(0, "Stop", actionIntent(TransferActionReceiver.ACTION_STOP, transfer.transferId))
      .build()
  }

  fun show(transferId: String, notification: Notification) = runCatching {
    // Without POST_NOTIFICATIONS this is dropped; a user-initiated job still shows in Task Manager.
    manager.notify(idFor(transferId), notification)
  }

  fun cancel(transferId: String) = manager.cancel(idFor(transferId))

  private fun actionIntent(action: String, transferId: String): PendingIntent {
    val intent = Intent(context, TransferActionReceiver::class.java).setAction(action)
      .putExtra(TransferActionReceiver.EXTRA_TRANSFER_ID, transferId)
    return PendingIntent.getBroadcast(context, "$action$transferId".hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun openAppIntent(): PendingIntent? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    return PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun percent(done: Long, total: Long): Long = if (total == 0L) 100 else done * 100 / total
}

/** A stable job (and notification) id for a transfer: the first 31 bits of its random id. */
fun jobIdFor(transferId: String): Int = (transferId.substring(0, 8).toLong(16) and 0x7fffffff).toInt()
