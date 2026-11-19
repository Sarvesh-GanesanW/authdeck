package dev.authdeck.transfer

/** The contract's `TransferDirection` (index.ts). */
enum class Direction(val wire: String) {
  UPLOAD("upload"),
  DOWNLOAD("download");

  companion object {
    fun fromWire(wire: String): Direction = entries.first { it.wire == wire }
  }
}

/** The contract's `TransferState` (index.ts). */
enum class TransferState(val wire: String) {
  RUNNING("running"),
  PAUSED("paused"),
  WAITING_TOKEN("waiting-token"),
  FAILED("failed"),
  DONE("done"),
  CANCELLED("cancelled");

  val isFinal: Boolean get() = this == FAILED || this == DONE || this == CANCELLED

  companion object {
    fun fromWire(wire: String): TransferState = entries.first { it.wire == wire }
  }
}

/** The contract's `PausedEvent.reason`. */
enum class PauseReason(val wire: String) {
  PERSON("person"),
  NETWORK("network"),
  BACKGROUND_LIMIT("background-limit"),
}

/** The contract's `TransferErrorCode`: what a promise rejects with and what `onFailed` carries. */
enum class TransferErrorCode(val wire: String) {
  BAD_INPUT("bad_input"),
  SOURCE_UNREADABLE("source_unreadable"),
  PIN_MISMATCH("pin_mismatch"),
  UNREACHABLE("unreachable"),
  INSUFFICIENT_SPACE("insufficient_space"),
  DISK_FULL("disk_full"),
  TRANSFER_UNKNOWN("transfer_unknown"),
  SOURCE_CHANGED("source_changed"),
  CHUNK_MISMATCH("chunk_mismatch"),
  TOO_MANY_RETRIES("too_many_retries"),
  NOT_ALLOWED("not_allowed"),
  UNKNOWN_TRANSFER("unknown_transfer"),
  INTERNAL("internal");

  companion object {
    fun fromWire(wire: String): TransferErrorCode = entries.first { it.wire == wire }
  }
}

/** A transfer ended for good. The message is for people: it never carries a token, URI or file bytes. */
class TransferFailure(val code: TransferErrorCode, message: String, cause: Throwable? = null) :
  Exception(message, cause)
