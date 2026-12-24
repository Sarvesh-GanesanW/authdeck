package dev.authdeck.transfer

import java.io.IOException
import java.security.cert.CertificateException
import javax.net.ssl.SSLPeerUnverifiedException

/** Backoff for failures a retry can fix: 250 ms doubling to 4 s, 10 attempts in all. */
data class RetryPolicy(
  val firstDelayMs: Long = 250,
  val maxDelayMs: Long = 4_000,
  val maxAttempts: Int = 10,
) {
  /** The wait after failed attempt number [failedAttempt] (1-based). */
  fun delayAfter(failedAttempt: Int): Long {
    require(failedAttempt >= 1) { "attempts count from 1" }
    val doublings = (failedAttempt - 1).coerceAtMost(MAX_SHIFT)
    return (firstDelayMs shl doublings).coerceAtMost(maxDelayMs)
  }

  fun hasAttemptsLeft(failedAttempts: Int): Boolean = failedAttempts < maxAttempts

  private companion object {
    /** Past this the shift would overflow; the cap is long reached by then. */
    const val MAX_SHIFT = 20
  }
}

/** What the agent said when it refused a request: HTTP status, its `error` code and, for 409s, the chunks. */
class AgentRefusal(val status: Int, val code: String, val chunks: List<Int> = emptyList()) :
  IOException("The agent refused the request ($status $code).")

/** What the chunk loop does about one failed request (docs/file-transfer.md, the error table). */
sealed interface FailureVerdict {
  /** Wait per [RetryPolicy] and try again. */
  data object Retry : FailureVerdict

  /**
   * The agent is at its connection limit for this device: wait per [RetryPolicy] and try again
   * without spending an attempt. The phone's connection count is set by JavaScript and the
   * agent's limit can change, so being over it is not a failure of this request.
   */
  data object Busy : FailureVerdict

  /** The token ended: get a new one through JavaScript (`onNeedsToken`), then retry. */
  data object NeedsToken : FailureVerdict

  /** The agent wants these chunks (again): finish came early, or they disagree with the manifest. */
  data class Resend(val chunks: List<Int>) : FailureVerdict

  /** Retrying cannot help. */
  data class Fatal(val code: TransferErrorCode) : FailureVerdict
}

private const val HTTP_UNAUTHORIZED = 401
private const val HTTP_FORBIDDEN = 403
private const val HTTP_NOT_FOUND = 404
private const val HTTP_CONFLICT = 409
private const val HTTP_INSUFFICIENT_STORAGE = 507
private const val HTTP_SERVICE_UNAVAILABLE = 503
private const val HTTP_SERVER_ERROR = 500
private const val TOO_MANY_CONNECTIONS = "too_many_connections"
private val HTTP_REDIRECTS = 300..399

fun verdictFor(refusal: AgentRefusal): FailureVerdict = when {
  refusal.status == HTTP_UNAUTHORIZED -> FailureVerdict.NeedsToken
  refusal.status == HTTP_FORBIDDEN -> FailureVerdict.Fatal(TransferErrorCode.NOT_ALLOWED)
  refusal.status == HTTP_NOT_FOUND -> FailureVerdict.Fatal(TransferErrorCode.TRANSFER_UNKNOWN)
  refusal.status == HTTP_CONFLICT -> conflictVerdict(refusal)
  refusal.status == HTTP_INSUFFICIENT_STORAGE -> FailureVerdict.Fatal(
    if (refusal.code == "disk_full") TransferErrorCode.DISK_FULL else TransferErrorCode.INSUFFICIENT_SPACE,
  )
  refusal.status == HTTP_SERVICE_UNAVAILABLE && refusal.code == TOO_MANY_CONNECTIONS -> FailureVerdict.Busy
  refusal.status >= HTTP_SERVER_ERROR -> FailureVerdict.Retry
  // The agent never redirects; one is unexpected, like the 4xx below, and is not followed.
  refusal.status in HTTP_REDIRECTS -> FailureVerdict.Fatal(TransferErrorCode.INTERNAL)
  // 400, 405, 411, 416: this client asked for something the protocol does not allow.
  else -> FailureVerdict.Fatal(TransferErrorCode.INTERNAL)
}

private fun conflictVerdict(refusal: AgentRefusal): FailureVerdict = when (refusal.code) {
  "chunk_busy" -> FailureVerdict.Retry
  "chunks_missing", "chunk_mismatch" -> FailureVerdict.Resend(refusal.chunks)
  "source_changed" -> FailureVerdict.Fatal(TransferErrorCode.SOURCE_CHANGED)
  // The agent found its half-received file replaced and ended the transfer: it no longer has it.
  "part_replaced" -> FailureVerdict.Fatal(TransferErrorCode.TRANSFER_UNKNOWN)
  else -> FailureVerdict.Fatal(TransferErrorCode.INTERNAL)
}

/** Network failures retry, except a pin mismatch, which never heals. OkHttp wraps it, so walk the causes. */
fun verdictFor(error: IOException): FailureVerdict = when {
  error is AgentRefusal -> verdictFor(error)
  error is SourceUnreadableException -> FailureVerdict.Fatal(TransferErrorCode.SOURCE_UNREADABLE)
  error is SourceShorterException -> FailureVerdict.Fatal(TransferErrorCode.SOURCE_CHANGED)
  error is TargetWriteException ->
    FailureVerdict.Fatal(if (error.isDiskFull) TransferErrorCode.DISK_FULL else TransferErrorCode.INTERNAL)
  isPinFailure(error) -> FailureVerdict.Fatal(TransferErrorCode.PIN_MISMATCH)
  else -> FailureVerdict.Retry
}

fun isPinFailure(error: Throwable): Boolean =
  generateSequence(error) { it.cause }.any { it is CertificateException || it is SSLPeerUnverifiedException }
