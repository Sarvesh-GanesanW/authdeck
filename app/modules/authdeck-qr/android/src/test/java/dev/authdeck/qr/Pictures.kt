package dev.authdeck.qr

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.roundToInt
import kotlin.math.sin
import java.util.Random

/** A code as squares: `dark[row][column]`. */
class Code(val name: String, val text: String, val dark: Array<BooleanArray>)

/** How a code is photographed. Lengths are in pixels of the picture unless they say otherwise. */
data class Shot(
  /** Width of one square of the code. */
  val square: Double = 6.0,
  /** Turned in the picture plane, in degrees. */
  val turn: Double = 0.0,
  /** Tipped away from the camera, in degrees, around the axis `axis` (degrees). */
  val slant: Double = 0.0,
  val axis: Double = 0.0,
  /** Out of focus: the standard deviation of the blur. */
  val blur: Double = 0.6,
  /** Standard deviation of the noise, in grey steps out of 255. */
  val noise: Double = 3.0,
  val ink: Double = 35.0,
  val paper: Double = 215.0,
  /** Light squares on a dark page. */
  val lightOnDark: Boolean = false,
  /** Pixels of the photographed screen for each square of the code; 0 is paper. */
  val screenPixels: Int = 0,
  /** How far the hand moved while the picture was taken. */
  val moved: Double = 0.0,
  /** Where the middle of the code lies, from the middle of the picture, as a part of its height. */
  val dx: Double = 0.0,
  val dy: Double = 0.0,
  /** How much darker one side of the picture is than the other. */
  val shade: Double = 0.15,
)

class Picture(val width: Int, val height: Int, val grey: ByteArray)

/** Draws what a camera would see: the code on a page with some text around it, tipped, blurred and noisy. */
fun photograph(code: Code, shot: Shot, seed: Long, width: Int = 1280, height: Int = 960): Picture {
  val random = Random(seed)
  val n = code.dark.size
  val quiet = 4.0
  // Lines of "text" and boxes on the page around the code, in squares of the code.
  val clutter = List(60) {
    val w = 2 + random.nextInt(18); val h = 0.8 + random.nextDouble()
    val x = -n + random.nextInt(3 * n); val y = -n + random.nextInt(3 * n)
    doubleArrayOf(x.toDouble(), y.toDouble(), x + w.toDouble(), y + h)
  }
  val t = shot.turn * PI / 180; val s = shot.slant * PI / 180; val ax = shot.axis * PI / 180
  val distance = 2.6 * n * shot.square // focal length in pixels; close enough to bend the lines
  val cx = width / 2.0 + shot.dx * height + random.nextDouble(); val cy = height / 2.0 + shot.dy * height + random.nextDouble()
  // The page: u and v across it, rotated by turn, then tipped by slant around the axis.
  fun out(u: Double, v: Double): DoubleArray {
    val x = u * cos(t) - v * sin(t); val y = u * sin(t) + v * cos(t)
    val along = x * cos(ax) + y * sin(ax); val across = -x * sin(ax) + y * cos(ax)
    val z = across * sin(s); val flat = across * cos(s)
    val px = along * cos(ax) - flat * sin(ax); val py = along * sin(ax) + flat * cos(ax)
    val k = distance / (distance + z)
    return doubleArrayOf(cx + px * k, cy + py * k)
  }
  val span = n * shot.square / 2
  val back = invert(homography(
    doubleArrayOf(0.0, 0.0, n.toDouble(), 0.0, n.toDouble(), n.toDouble(), 0.0, n.toDouble()),
    out(-span, -span) + out(span, -span) + out(span, span) + out(-span, span),
  ))
  val light = if (shot.lightOnDark) shot.ink else shot.paper
  val dark = if (shot.lightOnDark) shot.paper else shot.ink
  fun page(x: Double, y: Double): Double {
    val inside = x >= 0 && y >= 0 && x < n && y < n
    var value = if (inside) {
      if (code.dark[y.toInt()][x.toInt()]) dark else light
    } else if (x > -quiet && y > -quiet && x < n + quiet && y < n + quiet) {
      light
    } else if (clutter.any { x >= it[0] && y >= it[1] && x < it[2] && y < it[3] }) {
      (dark + light) / 2 + (dark - light) * 0.3
    } else light
    if (shot.screenPixels > 0) {
      // The dark lines between the pixels of a screen.
      val a = x * shot.screenPixels; val b = y * shot.screenPixels
      val gx = a - Math.floor(a); val gy = b - Math.floor(b)
      if (gx > 0.82 || gy > 0.75) value *= 0.25 else value *= 1.15
    }
    return value
  }
  val sub = if (shot.screenPixels > 0) 5 else 3
  val sharp = DoubleArray(width * height)
  for (y in 0 until height) for (x in 0 until width) {
    var sum = 0.0
    for (j in 0 until sub) for (i in 0 until sub) {
      val px = x + (i + 0.5) / sub; val py = y + (j + 0.5) / sub
      val w = back[6] * px + back[7] * py + back[8]
      sum += page((back[0] * px + back[1] * py + back[2]) / w, (back[3] * px + back[4] * py + back[5]) / w)
    }
    sharp[y * width + x] = sum / (sub * sub)
  }
  val soft = blur(moved(sharp, width, height, shot.moved, random.nextDouble() * PI), width, height, shot.blur)
  val grey = ByteArray(width * height)
  for (y in 0 until height) for (x in 0 until width) {
    val lit = soft[y * width + x] * (1 - shot.shade * x / width)
    grey[y * width + x] = (lit + random.nextGaussian() * shot.noise).roundToInt().coerceIn(0, 255).toByte()
  }
  return Picture(width, height, grey)
}

private fun moved(of: DoubleArray, width: Int, height: Int, by: Double, direction: Double): DoubleArray {
  if (by < 0.5) return of
  val n = Math.ceil(by * 2).toInt()
  val dx = IntArray(n) { (cos(direction) * by * ((it + 0.5) / n - 0.5)).roundToInt() }; val dy = IntArray(n) { (sin(direction) * by * ((it + 0.5) / n - 0.5)).roundToInt() }
  return DoubleArray(of.size) { at ->
    val x = at % width; val y = at / width
    var sum = 0.0
    for (i in 0 until n) sum += of[(y + dy[i]).coerceIn(0, height - 1) * width + (x + dx[i]).coerceIn(0, width - 1)]
    sum / n
  }
}

private fun blur(of: DoubleArray, width: Int, height: Int, sigma: Double): DoubleArray {
  if (sigma <= 0.05) return of
  val r = Math.ceil(sigma * 3).toInt()
  val k = DoubleArray(2 * r + 1) { exp(-(it - r) * (it - r) / (2 * sigma * sigma)) }
  val total = k.sum()
  val across = DoubleArray(of.size); val done = DoubleArray(of.size)
  for (y in 0 until height) for (x in 0 until width) {
    var sum = 0.0
    for (i in -r..r) sum += k[i + r] * of[y * width + (x + i).coerceIn(0, width - 1)]
    across[y * width + x] = sum / total
  }
  for (y in 0 until height) for (x in 0 until width) {
    var sum = 0.0
    for (i in -r..r) sum += k[i + r] * across[(y + i).coerceIn(0, height - 1) * width + x]
    done[y * width + x] = sum / total
  }
  return done
}

/** The projective map that takes four points to four others (x, y, x, y, …), as nine numbers. */
private fun homography(from: DoubleArray, to: DoubleArray): DoubleArray {
  val m = Array(8) { DoubleArray(9) }
  for (i in 0 until 4) {
    val x = from[2 * i]; val y = from[2 * i + 1]; val u = to[2 * i]; val v = to[2 * i + 1]
    m[2 * i] = doubleArrayOf(x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y, u)
    m[2 * i + 1] = doubleArrayOf(0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y, v)
  }
  for (c in 0 until 8) {
    val p = (c until 8).maxByOrNull { Math.abs(m[it][c]) }!!
    val row = m[p]; m[p] = m[c]; m[c] = row
    for (r in 0 until 8) if (r != c) {
      val f = m[r][c] / m[c][c]
      for (k in c until 9) m[r][k] -= f * m[c][k]
    }
  }
  return DoubleArray(9) { if (it == 8) 1.0 else m[it][8] / m[it][it] }
}

private fun invert(h: DoubleArray): DoubleArray = doubleArrayOf(
  h[4] * h[8] - h[5] * h[7], h[2] * h[7] - h[1] * h[8], h[1] * h[5] - h[2] * h[4],
  h[5] * h[6] - h[3] * h[8], h[0] * h[8] - h[2] * h[6], h[2] * h[3] - h[0] * h[5],
  h[3] * h[7] - h[4] * h[6], h[1] * h[6] - h[0] * h[7], h[0] * h[4] - h[1] * h[3],
)
