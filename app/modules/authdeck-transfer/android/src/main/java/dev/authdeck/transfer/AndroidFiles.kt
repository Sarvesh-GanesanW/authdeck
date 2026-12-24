package dev.authdeck.transfer

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.system.ErrnoException
import android.system.Os
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.ByteBuffer
import java.nio.channels.FileChannel

private const val NANOS_PER_SECOND = 1_000_000_000L

/** Copies at most [maxBytes] bytes from [input] to [output] and returns how many were copied. */
internal fun copyBounded(input: InputStream, output: OutputStream, maxBytes: Long): Long {
  val buffer = ByteArray(IO_BUFFER_BYTES)
  var total = 0L
  while (total < maxBytes) {
    val toRead = minOf(buffer.size.toLong(), maxBytes - total).toInt()
    val read = input.read(buffer, 0, toRead)
    if (read < 0) break
    if (read > 0) {
      output.write(buffer, 0, read)
      total += read
    }
  }
  return total
}

/** A [ByteSource] over an open descriptor; positional reads, so workers share it. */
private class DescriptorSource(private val descriptor: ParcelFileDescriptor) : ByteSource {
  private val channel: FileChannel = FileInputStream(descriptor.fileDescriptor).channel

  override val modifiedAt: Long
    get() = try {
      val stat = Os.fstat(descriptor.fileDescriptor)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) stat.st_mtim.tv_sec * NANOS_PER_SECOND + stat.st_mtim.tv_nsec else stat.st_mtime * NANOS_PER_SECOND
    } catch (unknown: ErrnoException) {
      0
    }

  override fun read(position: Long, buffer: ByteArray, length: Int): Int =
    channel.read(ByteBuffer.wrap(buffer, 0, length), position)

  override fun close() = descriptor.close()
}

/** A [ByteTarget] over a descriptor opened "rw": positional writes, fdatasync on [flush]. */
class DescriptorTarget(private val descriptor: ParcelFileDescriptor) : ByteTarget {
  private val channel: FileChannel = FileOutputStream(descriptor.fileDescriptor).channel

  override fun write(position: Long, buffer: ByteArray, length: Int) {
    val bytes = ByteBuffer.wrap(buffer, 0, length)
    var at = position
    while (bytes.hasRemaining()) at += channel.write(bytes, at)
  }

  override fun flush() = channel.force(false)

  override fun size(): Long = channel.size()

  override fun close() = descriptor.close()
}

/**
 * Opens what an upload reads. Picker and share URIs are nearly always backed by a real file,
 * which is read in place at any offset. A provider that streams through a pipe (some cloud
 * drives) cannot seek, so its bytes are copied once into the app's cache and read from there.
 */
class UploadSources(private val context: Context) {
  private val resolver: ContentResolver = context.contentResolver
  private val stagingDir = File(context.cacheDir, "authdeck-transfer")

  /** Fails with `source_unreadable` if the file is gone or unreadable, and with `source_changed` if it is not [expectedSize] bytes. */
  fun open(transferId: String, uri: Uri, expectedSize: Long): ByteSource {
    val staged = stagedFile(transferId)
    if (staged.exists() && staged.length() == expectedSize) {
      runCatching { openStaged(staged) }.getOrNull()?.let { return it }
    }
    val descriptor = openForRead(uri)
    val size = descriptor.statSize
    if (size >= 0) {
      if (size != expectedSize) {
        descriptor.close()
        throw TransferFailure(TransferErrorCode.SOURCE_CHANGED, "The file is $size bytes now, not $expectedSize: it changed after it was picked. Send it again.")
      }
      return DescriptorSource(descriptor)
    }
    descriptor.close()
    return openStaged(stage(transferId, uri, expectedSize))
  }

  /** The size of [uri], or -1 if the provider does not say. */
  fun sizeOf(uri: Uri): Long = openForRead(uri).use { it.statSize }

  fun discardStaged(transferId: String) {
    stagedFile(transferId).delete()
  }

  private fun openForRead(uri: Uri): ParcelFileDescriptor =
    try {
      resolver.openFileDescriptor(uri, "r")
    } catch (denied: SecurityException) {
      throw TransferFailure(TransferErrorCode.SOURCE_UNREADABLE, "AuthDeck may no longer read this file (the app that shared it took back access). Pick or share it again.", denied)
    } catch (missing: IOException) {
      throw TransferFailure(TransferErrorCode.SOURCE_UNREADABLE, "The file is gone or cannot be opened. Pick it again.", missing)
    } ?: throw TransferFailure(TransferErrorCode.SOURCE_UNREADABLE, "The file cannot be opened. Pick it again.")

  private fun stage(transferId: String, uri: Uri, expectedSize: Long): File {
    stagingDir.mkdirs()
    val target = stagedFile(transferId)
    val copied = try {
      val stream = resolver.openInputStream(uri) ?: throw IOException("no stream")
      stream.use { input ->
        FileOutputStream(target).use { output -> copyBounded(input, output, expectedSize + 1) }
      }
    } catch (denied: SecurityException) {
      target.delete()
      throw TransferFailure(
        TransferErrorCode.SOURCE_UNREADABLE,
        "AuthDeck may no longer read this file (the app that shared it took back access). Pick or share it again.",
        denied,
      )
    } catch (error: IOException) {
      target.delete()
      throw TransferFailure(TransferErrorCode.SOURCE_UNREADABLE, "The file could not be read. Pick it again.", error)
    }
    if (copied != expectedSize) {
      target.delete()
      val detail = if (copied > expectedSize) "more than $expectedSize" else "$copied"
      throw TransferFailure(
        TransferErrorCode.SOURCE_CHANGED,
        "The file is $detail bytes now, not $expectedSize: it changed after it was picked. Send it again.",
      )
    }
    return target
  }

  private fun openStaged(file: File): ByteSource =
    DescriptorSource(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY))

  private fun stagedFile(transferId: String) = File(stagingDir, "$transferId.source")
}
