package dev.authdeck.ftspike

import java.io.IOException
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject

private val JSON = "application/json".toMediaType()
private const val MAX_ATTEMPTS = 10
private const val FIRST_BACKOFF_MS = 250L
private const val MAX_BACKOFF_MS = 4_000L

/** What the agent says when it refuses a request: HTTP status plus its `error` code. */
class AgentRefusal(val status: Int, val code: String, val body: JSONObject) :
    IOException("The agent refused ($status $code): ${body.optString("message")}")

/** A pin mismatch never heals by retrying; walk the causes, since OkHttp wraps it. */
fun isTrustFailure(error: Throwable): Boolean =
    generateSequence(error) { it.cause }.any { it is java.security.cert.CertificateException || it is javax.net.ssl.SSLPeerUnverifiedException }

/** A refusal that retrying will not fix. */
class FatalTransferError(message: String, cause: Throwable? = null) : Exception(message, cause)

/**
 * SPIKE STAND-IN for the Noise link: the control port hands out offers, tokens and the pin.
 * In the app these are encrypted requests on the paired link.
 */
class ControlLink(private val baseUrl: String, private val deviceId: String) {
    private val http = OkHttpClient()

    fun offerUpload(name: String, size: Long, chunkSize: Int): JSONObject =
        post("/control/upload-offer", JSONObject().put("name", name).put("size", size).put("chunkSize", chunkSize))

    fun offerDownload(path: String, chunkSize: Int): JSONObject =
        post("/control/download-offer", JSONObject().put("path", path).put("chunkSize", chunkSize))

    fun newToken(transferId: String): JSONObject = post("/control/token", JSONObject().put("transferId", transferId))

    private fun post(path: String, body: JSONObject): JSONObject {
        val request = Request.Builder().url(baseUrl + path)
            .post(body.put("deviceId", deviceId).toString().toRequestBody(JSON)).build()
        http.newCall(request).execute().use { response ->
            val reply = JSONObject(response.body!!.string())
            if (!response.isSuccessful) throw FatalTransferError("The agent refused the offer: ${reply.optString("error")} — ${reply.optString("message")}")
            return reply
        }
    }
}

/** The current bearer token; a refused one is swapped for a fresh one exactly once, however many workers saw it fail. */
class TokenHolder(private val control: ControlLink, private val transferId: String, initial: String) {
    @Volatile var token: String = initial
        private set

    /** Returns true when this call fetched the new token. */
    @Synchronized fun renew(refused: String): Boolean {
        if (token != refused) return false
        token = control.newToken(transferId).getString("token")
        return true
    }
}

/** Counters a run reports at the end. */
class RunStats {
    @Volatile var retries = 0
    @Volatile var corruptChunks = 0
    @Volatile var tokenRenewals = 0
    val chunksMoved = java.util.concurrent.atomic.AtomicInteger()
}

class TransferSession(
    val client: OkHttpClient,
    private val baseUrl: String,
    val transferId: String,
    val tokens: TokenHolder,
    val stats: RunStats,
) {
    fun url(suffix: String = ""): String = "$baseUrl/ft/v1/transfers/$transferId$suffix"

    fun authorized(suffix: String = ""): Request.Builder =
        Request.Builder().url(url(suffix)).header("Authorization", "Bearer ${tokens.token}")

    fun status(): JSONObject = withRetries("status") { execute(authorized().get().build()) { JSONObject(it.body!!.string()) } }

    fun finish(body: JSONObject): JSONObject =
        withRetries("finish") { execute(authorized("/finish").post(body.toString().toRequestBody(JSON)).build()) { JSONObject(it.body!!.string()) } }

    /** Runs the call; a non-2xx reply becomes an [AgentRefusal]. */
    fun <T> execute(request: Request, onSuccess: (Response) -> T): T =
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                val text = response.body?.string().orEmpty()
                val body = runCatching { JSONObject(text) }.getOrElse { JSONObject().put("error", "http_${response.code}") }
                throw AgentRefusal(response.code, body.optString("error"), body)
            }
            onSuccess(response)
        }

    /**
     * Retries network failures and refusals that a retry can fix, with exponential backoff. A
     * refused token is renewed over the control link first. Anything else ends the transfer.
     */
    fun <T> withRetries(what: String, attempt: () -> T): T {
        var backoff = FIRST_BACKOFF_MS
        var lastFailure: Exception? = null
        repeat(MAX_ATTEMPTS) {
            val tokenUsed = tokens.token
            try {
                return attempt()
            } catch (refusal: AgentRefusal) {
                if (refusal.status == 401) {
                    runCatching { tokens.renew(tokenUsed) }.onSuccess { renewed -> if (renewed) stats.tokenRenewals++ }
                } else if (refusal.code != "chunk_busy" && refusal.status < 500) {
                    throw FatalTransferError("$what: ${refusal.message}", refusal)
                }
                lastFailure = refusal
            } catch (network: IOException) {
                if (isTrustFailure(network)) {
                    throw FatalTransferError("$what: ${network.message}", network)
                }
                lastFailure = network
            }
            stats.retries++
            Thread.sleep(backoff)
            backoff = (backoff * 2).coerceAtMost(MAX_BACKOFF_MS)
        }
        throw FatalTransferError("$what failed $MAX_ATTEMPTS times; last: ${lastFailure?.message}", lastFailure)
    }
}
