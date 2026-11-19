package dev.authdeck.transfer

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.os.StatFs
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileNotFoundException

/** Where a finished download ended up. */
data class SavedFile(val uri: String, val name: String)

/** Keep this much free on the phone beyond the file itself, like the agent's reserve. */
private const val FREE_SPACE_RESERVE = 256L * 1024 * 1024

private const val FOLDER = "AuthDeck"

/**
 * Saves downloads where people find them: `Downloads/AuthDeck`. On Android 10+ the bytes go
 * straight into a pending MediaStore item, which other apps cannot see until [publish] clears
 * `IS_PENDING`; no storage permission is needed for the app's own items. Android 9 and older
 * would need WRITE_EXTERNAL_STORAGE (the app blocks it), so there the file goes to the app's own
 * `Android/data/…/files/Download/AuthDeck`, which file managers show.
 */
class DownloadSaver(private val context: Context) {
  private val resolver: ContentResolver = context.contentResolver

  /** Fails with `insufficient_space` unless the phone has room for [size] bytes plus a reserve. */
  fun checkFreeSpace(size: Long) {
    val free = StatFs(Environment.getExternalStorageDirectory().path).availableBytes
    if (free < size + FREE_SPACE_RESERVE) {
      throw TransferFailure(
        TransferErrorCode.INSUFFICIENT_SPACE,
        "The phone needs ${mib(size + FREE_SPACE_RESERVE)} MB free for this file and has ${mib(free)} MB. Free some space and try again.",
      )
    }
  }

  /** Creates the hidden item the chunks are written into and returns its URI. */
  fun createPending(transferId: String, name: String): String =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) createPendingItem(name) else createLegacyPart(transferId)

  /** Opens the pending item for positional writes; null if it no longer exists (it expired, or someone deleted it). */
  fun openTarget(targetUri: String): ByteTarget? =
    try {
      resolver.openFileDescriptor(Uri.parse(targetUri), "rw")?.let(::DescriptorTarget)
    } catch (gone: FileNotFoundException) {
      null
    } catch (gone: IllegalArgumentException) {
      null
    }

  /** Makes the finished file visible under its final name; the name is whatever MediaStore settled on. */
  fun publish(targetUri: String, name: String): SavedFile {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val uri = Uri.parse(targetUri)
      resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
      return SavedFile(targetUri, displayNameOf(uri) ?: name)
    }
    val part = File(Uri.parse(targetUri).path!!)
    val folder = legacyFolder()
    val finalName = firstFreeName(name) { File(folder, it).exists() }
    val placed = File(folder, finalName)
    if (!part.renameTo(placed)) throw TransferFailure(TransferErrorCode.INTERNAL, "Could not move the received file into place. Try again.")
    return SavedFile(Uri.fromFile(placed).toString(), finalName)
  }

  fun discard(targetUri: String) {
    val uri = Uri.parse(targetUri)
    if (uri.scheme == ContentResolver.SCHEME_FILE) {
      File(uri.path!!).delete()
    } else {
      runCatching { resolver.delete(uri, null, null) }
    }
  }

  private fun createPendingItem(name: String): String {
    val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val freeName = firstFreeName(name, ::isNameTakenInFolder)
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, freeName)
      put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/$FOLDER")
      put(MediaStore.MediaColumns.IS_PENDING, 1)
      mimeTypeFor(freeName)?.let { put(MediaStore.MediaColumns.MIME_TYPE, it) }
    }
    val uri = resolver.insert(collection, values)
      ?: throw TransferFailure(TransferErrorCode.INTERNAL, "Android would not create the file in Downloads. Check that storage is available and try again.")
    return uri.toString()
  }

  /**
   * Whether a file of ours with this name is already in the folder, pending ones included. Other
   * apps' files are invisible here; MediaStore itself renames to "name (1).ext" on a clash with
   * those, and [publish] reports the name it chose.
   */
  private fun isNameTakenInFolder(candidate: String): Boolean {
    val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val selection = "${MediaStore.MediaColumns.RELATIVE_PATH} = ? AND ${MediaStore.MediaColumns.DISPLAY_NAME} = ?"
    val args = arrayOf("${Environment.DIRECTORY_DOWNLOADS}/$FOLDER/", candidate)
    val query = Bundle().apply {
      putString(ContentResolver.QUERY_ARG_SQL_SELECTION, selection)
      putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, args)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) putInt(MediaStore.QUERY_ARG_MATCH_PENDING, MediaStore.MATCH_INCLUDE)
    }
    return resolver.query(collection, arrayOf(MediaStore.MediaColumns._ID), query, null)?.use { it.count > 0 } ?: false
  }

  private fun displayNameOf(uri: Uri): String? =
    resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) cursor.getString(0) else null
    }

  private fun legacyFolder(): File =
    File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), FOLDER).apply { mkdirs() }

  private fun createLegacyPart(transferId: String): String {
    val part = File(legacyFolder(), ".$transferId.part")
    part.createNewFile()
    return Uri.fromFile(part).toString()
  }

  private fun mimeTypeFor(name: String): String? =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase())

  private fun mib(bytes: Long): Long = bytes / (1024 * 1024)
}
