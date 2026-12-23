package dev.authdeck.transfer

import android.app.Activity
import android.content.ClipData
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.provider.OpenableColumns
import android.util.Log
import java.io.File
import java.io.IOException
import java.net.URI
import java.util.UUID
import kotlin.concurrent.thread

private const val TAG = "AuthdeckTransfer"

/**
 * Whether a shared URI may be read: only a `content://` URI another app serves. The share screen
 * is exported, so any app can hand it a URI; reading a `file://` one, or one from AuthDeck's own
 * providers, would read AuthDeck's private files with AuthDeck's rights and send them to the
 * computer. [providerPackage] names the package serving an authority (null when none does: then
 * nothing can be opened, and it is not ours either).
 *
 * [authority] is the decoded authority and [encodedAuthority] the one as written. An authority
 * with user info (`0@dev.authdeck.app.FileSystemFileProvider`, `@` possibly written `%40`) names
 * no provider here, yet ContentResolver drops the `<userId>@` before it opens one, so the open
 * would reach AuthDeck's own. No real share needs user info, so any is refused.
 */
fun isReadableShare(
  scheme: String?,
  authority: String?,
  encodedAuthority: String?,
  ownPackage: String,
  providerPackage: (String) -> String?,
): Boolean {
  if (!ContentResolver.SCHEME_CONTENT.equals(scheme, ignoreCase = true) || authority.isNullOrEmpty()) return false
  if (hasUserInfo(authority) || hasUserInfo(encodedAuthority)) return false
  return providerPackage(withoutUserId(authority)) != ownPackage
}

private const val ENCODED_AT = "%40"

private fun hasUserInfo(authority: String?): Boolean =
  authority != null && ('@' in authority || authority.contains(ENCODED_AT, ignoreCase = true))

/** The authority ContentResolver opens: it strips a `<userId>@` prefix first. */
private fun withoutUserId(authority: String): String = authority.substringAfterLast('@')

/**
 * Returns the file referenced by [uri] if and only if it is a `file://` URI whose canonical
 * path sits inside [stagingDir]; null for everything else so arbitrary files can never be deleted.
 */
internal fun ownedSharedFile(uri: String, stagingDir: File): File? {
  if (!uri.startsWith("file://", ignoreCase = true)) return null
  val parsed = runCatching { URI(uri) }.getOrNull() ?: return null
  if (!parsed.scheme.equals("file", ignoreCase = true)) return null
  if (!parsed.authority.isNullOrEmpty() || parsed.rawQuery != null || parsed.rawFragment != null) return null
  val path = parsed.path ?: return null
  if (path.isEmpty()) return null
  val root = runCatching { stagingDir.canonicalFile }.getOrNull() ?: return null
  val candidate = runCatching { File(path).canonicalFile }.getOrNull() ?: return null
  val rootPrefix = root.path.trimEnd(File.separatorChar) + File.separatorChar
  if (!candidate.path.startsWith(rootPrefix) || candidate == root || candidate.isDirectory) return null
  return candidate
}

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
  private val packageManager = context.packageManager
  private val ownPackage = context.packageName
  private val stagingDir = File(context.cacheDir, "authdeck-shared")
  private val waiting = mutableListOf<SharedItem>()

  @Synchronized
  fun take(): List<SharedItem> = waiting.toList().also { waiting.clear() }

  /** Deletes [uri] if it is a staged copy owned by this inbox. */
  fun discardStaged(uri: String?) {
    if (uri == null) return
    ownedSharedFile(uri, stagingDir)?.delete()
  }

  /** Drops dismissed items from the inbox and deletes any staged copies they point to. */
  fun dismiss(uris: List<String>) {
    if (uris.isEmpty()) return
    val dismissed = uris.toSet()
    synchronized(this) { waiting.removeAll { it.uri in dismissed } }
    for (uri in dismissed) {
      ownedSharedFile(uri, stagingDir)?.delete()
    }
  }

  /** The [uris] that may be read: `content://` ones other apps serve (see [isReadableShare]). */
  fun readable(uris: List<Uri>): List<Uri> = uris.filter { uri ->
    val readable = uri.userInfo == null &&
      isReadableShare(uri.scheme, uri.authority, uri.encodedAuthority, ownPackage) { packageManager.resolveContentProvider(it, 0)?.packageName }
    if (!readable) Log.w(TAG, "refused a shared item that is not another app's content")
    readable
  }

  /** Describes the readable [uris] and queues them; a pipe-backed one is copied first, off the calling thread. */
  fun receive(uris: List<Uri>) {
    val accepted = readable(uris)
    if (accepted.isEmpty()) return
    thread(name = "authdeck-share") {
      val items = accepted.mapNotNull(::describe)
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
      Log.w(TAG, "a shared item could not be read: ${unreadable.javaClass.name}")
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
    val copy = File(stagingDir, "${UUID.randomUUID()}.shared")
    val size = try {
      val stream = resolver.openInputStream(uri) ?: throw IOException("no stream")
      stream.use { input ->
        copy.outputStream().use { output -> copyBounded(input, output, TransferLimits.MAX_FILE_SIZE + 1) }
      }
    } catch (error: Exception) {
      copy.delete()
      throw error
    }
    if (size > TransferLimits.MAX_FILE_SIZE) {
      copy.delete()
      throw IOException("shared item exceeds maximum supported size")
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
    val inbox = TransferManager.get(this).sharedInbox
    // Only readable URIs are passed on with a read grant, too.
    val uris = inbox.readable(sharedUris(intent))
    inbox.receive(uris)
    openApp(uris)
    finish()
  }

  private fun openApp(uris: List<Uri>) {
    val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    // Only a grant this activity holds can be passed on: asking Android to pass one it lacks (an app
    // that shared without granting read access) makes startActivity throw and AuthDeck crash.
    val held = uris.filter(::holdsRead)
    if (held.isNotEmpty()) {
      // Read grants last only as long as the activity holding them; pass them to the app's own screen.
      val clip = ClipData.newRawUri("shared", held.first())
      held.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
      launch.clipData = clip
      launch.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    try {
      startActivity(launch)
    } catch (refused: SecurityException) {
      // A provider that reports a grant it then refuses to pass on: open the app without the grants.
      Log.w(TAG, "passing on shared read grants was refused: ${refused.javaClass.name}")
      launch.clipData = null
      launch.flags = launch.flags and Intent.FLAG_GRANT_READ_URI_PERMISSION.inv()
      startActivity(launch)
    }
  }

  private fun holdsRead(uri: Uri): Boolean =
    checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION) ==
      PackageManager.PERMISSION_GRANTED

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
