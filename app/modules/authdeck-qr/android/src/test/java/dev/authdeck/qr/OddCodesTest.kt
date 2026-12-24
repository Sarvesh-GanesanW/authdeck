package dev.authdeck.qr

import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Random

/**
 * Codes that somebody made to do harm, and pictures no one expects. The reader hands over the text as it
 * stands or nothing at all, and never throws: an exception on its thread would end the app.
 */
class OddCodesTest {
  private val runs = System.getenv("QR_RUNS")?.toInt() ?: 2

  private fun read(picture: Picture, reader: QrReader = QrReader()) = reader.read(picture.grey, picture.width, picture.width, picture.height)

  @Test
  fun readsTheLargestCodesOrLeavesThem() {
    val digits = String(CharArray(7089) { '0' + (it * 7 + it / 11) % 10 })
    val letters = String(CharArray(4296) { "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:"[(it * 13 + it / 7) % 45] })
    val bytes = String(ByteArray(2953) { (it * 31 + it / 256).toByte() }, Charsets.ISO_8859_1)
    for ((name, text) in listOf("7089 digits" to digits, "4296 letters" to letters, "2953 bytes" to bytes)) {
      val code = drawn(name, text, ErrorCorrectionLevel.L)
      assertEquals(177, code.dark.size)
      val read = read(photograph(code, Shot(square = 5.1, turn = 2.0), 1))
      println("%-14s %s".format(name, if (read == null) "not read" else "read, ${read.length} signs"))
      // How bytes that are no text turn into letters is up to ZXing; digits and letters come through as they are.
      if (name != "2953 bytes") assertEquals(text, read) else assertNotNull(read)
    }
  }

  @Test
  fun handsOverAddressesCommandsAndControlSignsAsPlainText() {
    val texts = listOf(
      "https://example.com/?next=intent%3A%2F%2Fscan#x",
      "intent://pair#Intent;scheme=authdeck;package=dev.authdeck.app;end",
      "javascript:alert(document.cookie)",
      "\"; rm -rf ~ & del /s *.* | \$(reboot) `id` %PATH%",
      "authdeck://pair?v=2\u0000&n=\u0007\u001b[2J\r\n%00%s%n",
      "WIFI:T:WPA;S:Example;P:example;;",
    )
    for (text in texts) assertEquals(text, read(photograph(drawn("Text", text, ErrorCorrectionLevel.M), Shot(square = 10.0), 2)))
  }

  @Test
  fun readsOneOfTwoCodesAndNeverAMixture() {
    val setup = drawn("Setup", "otpauth://totp/Example:ada?secret=JBSWY3DPEHPK3PXP", ErrorCorrectionLevel.M)
    val other = drawn("Other", "https://example.com/app", ErrorCorrectionLevel.M)
    var read = 0
    repeat(4 * runs) { run ->
      val random = Random(run.toLong())
      val left = photograph(setup, Shot(square = 9.0 + random.nextInt(4), turn = random.nextDouble() * 10, noise = 6.0), run.toLong(), 640, 960)
      val right = photograph(other, Shot(square = 9.0 + random.nextInt(4), turn = random.nextDouble() * 10, noise = 6.0), run + 50L, 640, 960)
      val both = ByteArray(1280 * 960)
      for (y in 0 until 960) {
        System.arraycopy(left.grey, y * 640, both, y * 1280, 640)
        System.arraycopy(right.grey, y * 640, both, y * 1280 + 640, 640)
      }
      val text = read(Picture(1280, 960, both))
      assertTrue("a mixture: $text", text == null || text == setup.text || text == other.text)
      if (text != null) read++
    }
    assertEquals("pictures with two codes", 4 * runs, read)
  }

  @Test
  fun survivesDamagedCodesAndPicturesFullOfMarks() {
    val codes = setupCodes() + pairingCodes() + exportCodes()
    val known = codes.map { it.text }.toSet()
    val reader = QrReader()
    var read = 0
    repeat(60 * runs) { run ->
      val random = Random(run.toLong())
      val code = codes[random.nextInt(codes.size)]
      val picture = photograph(code, Shot(square = 2.5 + random.nextDouble() * 5, turn = random.nextDouble() * 360, slant = random.nextDouble() * 70, axis = random.nextDouble() * 180, noise = random.nextDouble() * 40, dx = random.nextDouble() - 0.5, dy = random.nextDouble() - 0.5), run.toLong(), 640, 480)
      repeat(random.nextInt(30)) { picture.spoil(random) }
      val text = read(picture, reader)
      assertTrue("a text that is in no code: $text", text == null || text in known)
      if (text != null) read++
    }
    println("damaged pictures: $read of ${60 * runs} read, none wrong")
  }

  /** Puts a corner mark, a block, noise or a stripe somewhere, also over the edge of the picture. */
  private fun Picture.spoil(random: Random) {
    val kind = random.nextInt(4); val one = 1 + random.nextInt(9); val side = 7 * one
    val left = random.nextInt(width + side) - side; val top = random.nextInt(height + side) - side
    for (y in maxOf(0, top) until minOf(height, top + side)) for (x in maxOf(0, left) until minOf(width, left + side)) {
      val u = (x - left) / one; val v = (y - top) / one
      val ring = maxOf(Math.abs(u - 3), Math.abs(v - 3))
      grey[y * width + x] = when (kind) {
        0 -> if (ring == 2) 230 else 20
        1 -> if (ring == 2) 20 else 230
        2 -> random.nextInt(256)
        else -> if ((u + v) % 2 == 0) 0 else 255
      }.toByte()
    }
  }
}
