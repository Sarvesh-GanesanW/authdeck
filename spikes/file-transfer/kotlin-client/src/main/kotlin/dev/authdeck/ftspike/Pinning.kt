package dev.authdeck.ftspike

import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Base64
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import okhttp3.ConnectionPool
import okhttp3.ConnectionSpec
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.TlsVersion

private const val CONNECT_TIMEOUT_SECONDS = 5L
private const val IO_TIMEOUT_SECONDS = 30L
private const val POOL_KEEP_ALIVE_MINUTES = 5L

fun spkiSha256Base64(certificate: X509Certificate): String =
    Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256").digest(certificate.publicKey.encoded))

/**
 * Trusts exactly one key: the agent's, whose SPKI SHA-256 came over the Noise link. No CA, no
 * dates, no names: the self-signed certificate is only a wrapper around the pinned key.
 * (On Android, extend X509ExtendedTrustManager instead, so Conscrypt does not add its own
 * hostname check on top.)
 */
class SpkiPinTrustManager(private val pinnedSpkiSha256: String) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<out X509Certificate>, authType: String) {
        val leaf = chain.firstOrNull() ?: throw CertificateException("The agent sent no certificate.")
        if (spkiSha256Base64(leaf) != pinnedSpkiSha256) {
            throw CertificateException("The agent's key does not match the paired one; refusing the connection.")
        }
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>, authType: String) =
        throw CertificateException("This trust manager only checks the agent.")

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}

/**
 * An OkHttp client that speaks only TLS 1.3 over HTTP/1.1 to the pinned agent. The agent is reached
 * by IP address, which its certificate does not name, so the host check is "the address we were
 * told to dial"; the pin is what proves the identity.
 */
fun pinnedClient(agentHost: String, pinnedSpkiSha256: String, maxConnections: Int): OkHttpClient {
    val trustManager = SpkiPinTrustManager(pinnedSpkiSha256)
    val tls = SSLContext.getInstance("TLSv1.3").apply { init(null, arrayOf(trustManager), null) }
    val tls13Only = ConnectionSpec.Builder(ConnectionSpec.RESTRICTED_TLS).tlsVersions(TlsVersion.TLS_1_3).build()
    return OkHttpClient.Builder()
        .sslSocketFactory(tls.socketFactory, trustManager)
        .hostnameVerifier { host, _ -> host == agentHost }
        .connectionSpecs(listOf(tls13Only))
        .protocols(listOf(Protocol.HTTP_1_1))
        .connectionPool(ConnectionPool(maxConnections, POOL_KEEP_ALIVE_MINUTES, TimeUnit.MINUTES))
        .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(IO_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(IO_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        // Chunk bodies hash as they stream, so a silent replay would hash twice: retries are ours.
        .retryOnConnectionFailure(false)
        .build()
}
