package dev.authdeck.qr

import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Random

/**
 * Reads made-up photographs: every kind of code AuthDeck meets, in every way it is held in front of a
 * camera. Run with `./gradlew :authdeck-qr:testDebugUnitTest` in app/android; the shares and times are
 * in the test's output.
 */
class QrReaderTest {
  /** Pictures of each code in each kind; QR_RUNS=20 gives the shares more weight. */
  private val runs = System.getenv("QR_RUNS")?.toInt() ?: 2

  @Test
  fun readsEveryKindOfPicture() {
    val groups = listOf("pairing code" to pairingCodes(), "setup code" to setupCodes(), "ten accounts" to exportCodes())
    val reader = QrReader()
    // The first pictures only warm the machine up, so that the times say something.
    repeat(10) { photograph(groups[0].second[0], Shot(), it.toLong()).let { p -> reader.read(p.grey, p.width, p.width, p.height) } }
    val times = ArrayList<Double>()
    val weak = ArrayList<String>()
    println("%-30s %-14s %8s %10s %10s".format("kind", "code", "read", "middle ms", "worst ms"))
    for (kind in KINDS) for ((group, codes) in groups) {
      var read = 0; var all = 0
      val here = ArrayList<Double>()
      val seeds = codes.flatMapIndexed { c, code -> List(runs) { run -> code to 100_000L * (c + 1) + run } }
      // Drawing the pictures takes far longer than reading them.
      val pictures = seeds.parallelStream().map { (code, seed) -> photograph(code, kind.shot(Random(seed), code), seed) }.toArray()
      for ((i, taken) in pictures.withIndex()) {
        val code = seeds[i].first; val picture = taken as Picture
        val start = System.nanoTime()
        val text = reader.read(picture.grey, picture.width, picture.width, picture.height)
        here.add((System.nanoTime() - start) / 1e6)
        assertTrue("wrong text for ${code.name}, ${kind.name}", text == null || text == code.text)
        if (text != null) read++
        all++
      }
      here.sort(); times.addAll(here)
      println("%-30s %-14s %7.1f%% %10.0f %10.0f".format(kind.name, group, 100.0 * read / all, here[here.size / 2], here.last()))
      // One picture missed out of a handful says little.
      if (all - read > maxOf(1.0, 0.1 * all)) weak.add("${kind.name}, $group: $read of $all")
    }
    times.sort()
    println("one picture: middle %.0f ms, worst %.0f ms, %d pictures".format(times[times.size / 2], times.last(), times.size))
    assertEquals("kinds read too seldom", emptyList<String>(), weak)
  }

  @Test
  fun readsNothingWhereNothingIs() {
    val reader = QrReader()
    val random = Random(3)
    val empty = Code("nothing", "", Array(40) { BooleanArray(40) })
    val stripes = Code("stripes", "", Array(60) { y -> BooleanArray(60) { x -> (x / 3 + y / 7) % 2 == 0 } })
    val dots = Code("dots", "", Array(80) { BooleanArray(80) { random.nextBoolean() } })
    val times = ArrayList<Double>()
    for (code in listOf(empty, stripes, dots)) for (seed in 0L until 4L) {
      val picture = photograph(code, Shot(square = 900.0 / code.dark.size, noise = 8.0), seed)
      val start = System.nanoTime()
      assertNull(reader.read(picture.grey, picture.width, picture.width, picture.height))
      times.add((System.nanoTime() - start) / 1e6)
    }
    println("a picture without a code: worst %.0f ms".format(times.maxOrNull()))
  }

  @Test
  fun keepsLettersOfEveryLanguage() {
    val text = "otpauth://totp/Bücher 工作:zoë?secret=JBSWY3DPEHPK3PXP"
    // Most sites write UTF-8 without saying so.
    val bytes = String(text.toByteArray(), Charsets.ISO_8859_1)
    val picture = photograph(drawn("Letters", bytes, ErrorCorrectionLevel.M), Shot(square = 12.0), 1)
    assertEquals(text, QrReader().read(picture.grey, picture.width, picture.width, picture.height))
  }

  @Test
  fun takesPicturesOfAnySizeAndWithPaddedRows() {
    val code = drawn("Letters", "otpauth://totp/Example:ada?secret=JBSWY3DPEHPK3PXP", ErrorCorrectionLevel.M)
    val picture = photograph(code, Shot(square = 9.0), 1, 640, 480)
    val stride = 704
    // As a camera hands it over: rows padded to the stride, the last one without its padding.
    val padded = ByteArray(stride * 479 + 640)
    for (y in 0 until 480) System.arraycopy(picture.grey, y * 640, padded, y * stride, 640)
    val reader = QrReader()
    assertEquals(code.text, reader.read(padded, stride, 640, 480))
    assertEquals(code.text, reader.read(picture.grey, 640, 640, 480))
    for ((w, h) in listOf(1 to 1, 2 to 9, 31 to 33, 64 to 40, 176 to 144)) assertNull(reader.read(ByteArray(w * h) { (it * 31).toByte() }, w, w, h))
  }
}
