package dev.authdeck.transfer

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.channels.FileChannel

/** A [ByteSource] over an open descriptor; positional reads, so workers share it. */
private class DescriptorSource(private val descriptor: ParcelFileDescriptor) : ByteSource {
  private val channel: FileChannel = FileInputStream(descriptor.fileDescriptor).channel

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

  /** Fails with `source_unreadable` if the file is gone, unreadable, or not [expectedSize] bytes. */
  fun open(transferId: String, uri: Uri, expectedSize: Long): ByteSource {
    val staged = stagedFile(transferId)
    if (staged.exists() && staged.length() == expectedSize) return openStaged(staged)
    val descriptor = openForRead(uri)
    val size = descriptor.statSize
    if (size >= 0) {
      if (size != expectedSize) {
        descriptor.close()
        throw TransferFailure(TransferErrorCode.SOURCE_UNREADABLE, "The file is $size bytes now, not $expectedSize: it changed after it was picked. Pick it again.")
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
      (resolver.openInputStream(uri) ?: throw IOException("no stream")).use { input ->
        FileOutputStream(target).use { output -> input.copyTo(output, IO_BUFFER_BYTES) }
      }
    } catch (error: IOException) {
      target.delete()
      throw TransferFailure(TransferErrorCode.SOURCE_UNREADABLE, "The file could not be read. Pick it again.", error)
    }
    if (copied != expectedSize) {
      target.delete()
      throw TransferFailure(TransferErrorCode.SOURCE_UNREADABLE, "The file is $copied bytes now, not $expectedSize: it changed after it was picked. Pick it again.")
    }
    return target
  }

  private fun openStaged(file: File): ByteSource =
    DescriptorSource(ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY))

  private fun stagedFile(transferId: String) = File(stagingDir, "$transferId.source")
}
