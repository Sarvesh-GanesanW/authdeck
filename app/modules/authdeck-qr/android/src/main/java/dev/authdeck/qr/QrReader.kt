package dev.authdeck.qr

import com.google.zxing.ReaderException
import com.google.zxing.common.BitMatrix
import com.google.zxing.qrcode.decoder.Decoder
import kotlin.math.sqrt

/**
 * Reads a QR code in a grey picture, on this device and in memory only. The rules of the code itself
 * (error correction, letters) are ZXing's; finding it and reading its squares is done here from the grey
 * values, because dense, small and blurred codes are lost once a picture is cut down to black and white.
 */
class QrReader {
  private val decoder = Decoder()
  /** Room for the smaller copies of a picture, used again for the next one. */
  private val smaller = arrayOfNulls<ByteArray>(SMALLER)
  private var pictures = 0

  /**
   * The text of a code in this picture, or null. Codes are looked for in copies of a half, a quarter and an
   * eighth of the size, where noise and the pixels of a screen are gone. Codes with squares of two or three
   * pixels only show in the full size, which takes longest, so that is done for every second picture.
   */
  @Synchronized
  fun read(grey: ByteArray, stride: Int, width: Int, height: Int): String? {
    val sizes = ArrayList<Grey>(SMALLER + 1)
    sizes.add(Grey(grey, stride, width, height))
    for (i in 0 until SMALLER) sizes.add(sizes[i].half(smaller[i]).also { smaller[i] = it.data })
    for (i in ORDER) read(sizes[i], sizes[i - 1])?.let { return it }
    return if (pictures++ % 2 == 0) read(sizes[0], null) else null
  }

  /** `finer` is the same picture with twice the width. */
  private fun read(picture: Grey, finer: Grey?): String? {
    if (picture.width < LEAST_SIDE || picture.height < LEAST_SIDE) return null
    for (lightInk in booleanArrayOf(false, true)) {
      for (corners in CodeFinder.corners(picture, lightInk)) {
        val text = if (finer != null && corners.topLeft.square < SMALL_SQUARE) read(finer, doubled(corners), lightInk) else read(picture, corners, lightInk)
        if (text != null) return text
      }
    }
    return null
  }

  private fun doubled(c: Corners): Corners {
    fun twice(s: Spot) = Spot(2 * s.x, 2 * s.y, 2 * s.square, s.clear)
    return Corners(twice(c.topLeft), twice(c.topRight), twice(c.bottomLeft), c.doubt)
  }

  private fun read(picture: Grey, corners: Corners, lightInk: Boolean): String? {
    val (size, rough) = CodeFinder.grid(picture, corners, lightInk) ?: return null
    val grid = settle(picture, size, rough, lightInk)
    val values = values(picture, size, grid)
    if (lightInk) for (i in values.indices) values[i] = 255 - values[i]
    for (sharpen in SHARPER) {
      val bits = squares(values, size, sharpen)
      try {
        val text = decoder.decode(bits).text
        if (!text.isNullOrEmpty()) return text
      } catch (_: ReaderException) {
        // Too many squares were wrong; the next look at them may be better.
      }
    }
    return null
  }

  /** Moves the grid until it lies on the marks: the three large ones and, in larger codes, the small ones between. */
  private fun settle(picture: Grey, size: Int, rough: Grid, lightInk: Boolean): Grid {
    val large = listOf(3.5 to 3.5, size - 3.5 to 3.5, 3.5 to size - 3.5)
    val small = CodeFinder.smallMarks(size).map { it.first + 0.5 to it.second + 0.5 }
    var grid = rough
    val fixed = ArrayList<DoubleArray>()
    for ((u, v) in large) place(picture, grid, u, v, LARGE_MARK, 0.75, lightInk)?.let { it[4] = 3.0; fixed.add(it) }
    if (fixed.size < 3 || small.isEmpty()) return grid
    // The far corner first: the three large marks say least about it.
    val far = small.maxByOrNull { it.first + it.second }!!
    place(picture, grid, far.first, far.second, SMALL_MARK, 3.0, lightInk)?.let { found ->
      Grid.fit(fixed + listOf(found), size)?.let { grid = it }
    }
    if (small.size > 1) for (reach in doubleArrayOf(1.25, 0.6)) {
      val found = small.mapNotNull { (u, v) -> place(picture, grid, u, v, SMALL_MARK, reach, lightInk) }
      if (found.size < 2) break
      Grid.fit(fixed + found, size)?.let { grid = it }
    }
    return grid
  }

  /** Looks for a mark near where the grid says it is. Gives the place in the code and the one in the picture. */
  private fun place(picture: Grey, grid: Grid, u: Double, v: Double, mark: Array<String>, reach: Double, lightInk: Boolean): DoubleArray? {
    var best = 0.45; var bu = 0.0; var bv = 0.0; var found = false
    fun look(du: Double, dv: Double) {
      val fit = fit(picture, grid, u + du, v + dv, mark) * (if (lightInk) -1 else 1)
      if (fit > best) { best = fit; bu = du; bv = dv; found = true }
    }
    val n = (reach / 0.5).toInt()
    for (j in -n..n) for (i in -n..n) look(i * 0.5, j * 0.5)
    if (!found) return null
    for (step in doubleArrayOf(0.25, 0.12)) {
      val cu = bu; val cv = bv
      for (j in -1..1) for (i in -1..1) if (i != 0 || j != 0) look(cu + i * step, cv + j * step)
    }
    return doubleArrayOf(u, v, grid.x(u + bu, v + bv), grid.y(u + bu, v + bv), best)
  }

  /** How alike the picture and a mark are, from -1 (the opposite) to 1. */
  private fun fit(picture: Grey, grid: Grid, u: Double, v: Double, mark: Array<String>): Double {
    val n = mark.size; val half = n / 2
    var sum = 0.0; var squares = 0.0; var inkSum = 0.0; var ink = 0
    for (j in 0 until n) for (i in 0 until n) {
      val value = 255 - picture.at(grid.x(u + i - half, v + j - half), grid.y(u + i - half, v + j - half))
      sum += value; squares += value * value
      if (mark[j][i] == '#') { inkSum += value; ink++ }
    }
    val total = n * n
    val spread = squares - sum * sum / total
    if (spread < 1) return 0.0
    val p = ink.toDouble() / total
    return (inkSum - p * sum) / sqrt(spread * total * p * (1 - p))
  }

  /** The grey value of every square: the mean of the middle of it. */
  private fun values(picture: Grey, size: Int, grid: Grid): DoubleArray {
    val values = DoubleArray(size * size)
    for (row in 0 until size) for (column in 0 until size) {
      var sum = 0.0
      for (j in -1..1) for (i in -1..1) {
        val u = column + 0.5 + i * 0.24; val v = row + 0.5 + j * 0.24
        sum += picture.at(grid.x(u, v), grid.y(u, v))
      }
      values[row * size + column] = sum / 9
    }
    return values
  }

  /** Which squares are ink. `sharpen` takes out what blur has carried over from the four squares beside. */
  private fun squares(values: DoubleArray, size: Int, sharpen: Double): BitMatrix {
    val sharp = if (sharpen == 0.0) values else DoubleArray(size * size) { at ->
      val x = at % size; val y = at / size
      fun beside(bx: Int, by: Int) = values[by.coerceIn(0, size - 1) * size + bx.coerceIn(0, size - 1)]
      values[at] * (1 + 4 * sharpen) - sharpen * (beside(x - 1, y) + beside(x + 1, y) + beside(x, y - 1) + beside(x, y + 1))
    }
    val tiles = (size + TILE - 1) / TILE
    val middles = DoubleArray(tiles * tiles) { at ->
      val left = (at % tiles * TILE + TILE / 2 - 5).coerceIn(0, size - 11); val top = (at / tiles * TILE + TILE / 2 - 5).coerceIn(0, size - 11)
      middle(sharp, size, left, top, 11)
    }
    val bits = BitMatrix(size)
    for (y in 0 until size) for (x in 0 until size) if (sharp[y * size + x] < middles[y / TILE * tiles + x / TILE]) bits.set(x, y)
    return bits
  }

  /** Halfway between the mean of the dark squares and the mean of the light ones in this part of the code. */
  private fun middle(values: DoubleArray, size: Int, left: Int, top: Int, side: Int): Double {
    var middle = 0.0
    for (y in top until top + side) for (x in left until left + side) middle += values[y * size + x]
    middle /= side * side
    repeat(2) {
      var dark = 0.0; var darks = 0; var light = 0.0; var lights = 0
      for (y in top until top + side) for (x in left until left + side) {
        val v = values[y * size + x]
        if (v < middle) { dark += v; darks++ } else { light += v; lights++ }
      }
      if (darks > 0 && lights > 0) middle = (dark / darks + light / lights) / 2
    }
    return middle
  }

  private companion object {
    /** How many smaller copies are made, each half as wide as the one before. */
    const val SMALLER = 3
    /** The order in which the copies are searched: the quarter finds most codes in the least time. */
    val ORDER = intArrayOf(2, 1, 3)
    /** The smallest code has 21 squares; below this there is nothing to find. */
    const val LEAST_SIDE = 32
    /** Squares narrower than this many pixels are read in the next larger copy. */
    const val SMALL_SQUARE = 3.5
    val SHARPER = doubleArrayOf(0.0, 0.15, 0.35, 0.7)
    const val TILE = 4
    val LARGE_MARK = arrayOf(".........", ".#######.", ".#.....#.", ".#.###.#.", ".#.###.#.", ".#.###.#.", ".#.....#.", ".#######.", ".........")
    val SMALL_MARK = arrayOf("#####", "#...#", "#.#.#", "#...#", "#####")
  }
}
