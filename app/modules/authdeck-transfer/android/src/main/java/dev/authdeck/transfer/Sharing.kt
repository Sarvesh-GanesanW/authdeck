package dev.authdeck.transfer

import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import java.io.File
import java.io.IOException
import java.util.UUID
import kotlin.concurrent.thread

/** A file another app shared to AuthDeck: the contract's `SharedItem`. */
data class SharedItem(val uri: String, val name: String, val size: Long, val mimeType: String?)

/**
 * Files shared to AuthDeck, held until JavaScript takes them. Nothing here starts a transfer:
 * JavaScript asks the person which computer to send to.
 *
 * An upload needs the size up front (the agent checks free space against it). A provider that
 * reports no size streams through a pipe, so such a file is copied once into the app's cache and
 * shared onwards as that copy.
 */
class SharedInbox(context: Context, private val onShared: (List<SharedItem>) -> Unit) {
  private val resolver = context.contentResolver
  private val stagingDir = File(context.cacheDir, "authdeck-shared")
  private val waiting = mutableListOf<SharedItem>()

  @Synchronized
  fun take(): List<SharedItem> = waiting.toList().also { waiting.clear() }

  /** Describes [uris] and queues them; a pipe-backed one is copied first, off the calling thread. */
  fun receive(uris: List<Uri>) {
    if (uris.isEmpty()) return
    thread(name = "authdeck-share") {
      val items = uris.mapNotNull(::describe)
      if (items.isEmpty()) return@thread
      synchronized(this) { waiting += items }
      onShared(items)
    }
  }

  private fun describe(uri: Uri): SharedItem? =
    try {
      val (name, reportedSize) = nameAndSize(uri)
      val size = if (reportedSize >= 0) reportedSize else descriptorSize(uri)
      if (size >= 0) SharedItem(uri.toString(), name, size, resolver.getType(uri)) else stage(uri, name)
    } catch (unreadable: Exception) {
      // Only the class: the message may carry the URI.
      Log.w("AuthdeckTransfer", "a shared item could not be read: ${unreadable.javaClass.name}")
      null
    }

  private fun nameAndSize(uri: Uri): Pair<String, Long> {
    val columns = arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
    resolver.query(uri, columns, null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) {
        val name = cursor.getString(0) ?: fallbackName(uri)
        val size = if (cursor.isNull(1)) -1 else cursor.getLong(1)
        return name to size
      }
    }
    return fallbackName(uri) to -1
  }

  private fun descriptorSize(uri: Uri): Long = resolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: -1

  private fun stage(uri: Uri, name: String): SharedItem {
    stagingDir.mkdirs()
    val copy = File(stagingDir, "${UUID.randomUUID()}-${name.replace('/', '_')}")
    val size = (resolver.openInputStream(uri) ?: throw IOException("no stream")).use { input ->
      copy.outputStream().use { input.copyTo(it, IO_BUFFER_BYTES) }
    }
    return SharedItem(Uri.fromFile(copy).toString(), name, size, resolver.getType(uri))
  }

  private fun fallbackName(uri: Uri): String = uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "shared file"
}

/**
 * The share-sheet entry ("AuthDeck" under Share, for any type). It shows nothing: it hands the
 * files to [SharedInbox], opens the app with the read grants passed on, and closes.
 */
class ShareReceiverActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val uris = sharedUris(intent)
    TransferManager.get(this).sharedInbox.receive(uris)
    openApp(uris)
    finish()
  }

  private fun openApp(uris: List<Uri>) {
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (uris.isNotEmpty()) {
      // Read grants last only as long as the activity holding them; pass them to the app's own screen.
      val clip = ClipData.newRawUri("shared", uris.first())
      uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
      launch.clipData = clip
      launch.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    startActivity(launch)
  }

  private fun sharedUris(intent: Intent?): List<Uri> {
    if (intent == null) return emptyList()
    val streams = when (intent.action) {
      Intent.ACTION_SEND -> listOfNotNull(streamExtra(intent))
      Intent.ACTION_SEND_MULTIPLE -> streamListExtra(intent)
      else -> emptyList()
    }
    val clip = intent.clipData
    val clipped = if (clip == null) emptyList() else (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }
    return (streams + clipped).distinct()
  }

  private fun streamExtra(intent: Intent): Uri? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(Intent.EXTRA_STREAM)
    }

  private fun streamListExtra(intent: Intent): List<Uri> =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
    }
}

/** The Pause and Stop buttons on the progress notification. */
class TransferActionReceiver : android.content.BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val transferId = intent.getStringExtra(EXTRA_TRANSFER_ID)?.takeIf(TransferLimits::isTransferId) ?: return
    val manager = TransferManager.get(context)
    val pending = goAsync()
    thread(name = "authdeck-transfer-action") {
      try {
        when (intent.action) {
          ACTION_PAUSE -> manager.pause(transferId)
          ACTION_STOP -> manager.cancel(transferId)
        }
      } catch (gone: TransferFailure) {
        // The transfer ended or was forgotten between the tap and now: nothing to do.
      } finally {
        pending.finish()
      }
    }
  }

  companion object {
    const val ACTION_PAUSE = "dev.authdeck.transfer.PAUSE"
    const val ACTION_STOP = "dev.authdeck.transfer.STOP"
    const val EXTRA_TRANSFER_ID = "transferId"
  }
}
