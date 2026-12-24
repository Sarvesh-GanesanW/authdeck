package dev.authdeck.qr

import com.google.zxing.common.BitArray
import com.google.zxing.common.BitMatrix

/** Side of the blocks the light is measured in. */
private const val BLOCK = 8
/** How many blocks around a block count for its light. */
private const val AROUND = 2
/** A part of the picture with less difference than this between dark and light holds no code. */
private const val LEAST_CONTRAST = 20
/** Pixels from one look to the next on the way to an edge, at the least. */
private const val EDGE_STEP = 0.25

/** A grey picture: one byte for each pixel, 0 is black. The bytes may be used again for the next picture. */
internal class Grey(val data: ByteArray, val stride: Int, val width: Int, val height: Int) {
  /** For each block, the grey value halfway between dark and light around it, or -1 where there is no contrast. */
  private var middles: IntArray? = null
  private val across get() = (width + BLOCK - 1) / BLOCK
  private val down get() = (height + BLOCK - 1) / BLOCK

  /** The value between pixels; what lies outside the picture has the value of its edge. */
  fun at(x: Double, y: Double): Double {
    val px = (x - 0.5).coerceIn(0.0, width - 1.001); val py = (y - 0.5).coerceIn(0.0, height - 1.001)
    val ix = px.toInt(); val iy = py.toInt()
    val fx = px - ix; val fy = py - iy
    val i = iy * stride + ix
    val top = (data[i].toInt() and 255) * (1 - fx) + (data[i + 1].toInt() and 255) * fx
    val low = (data[i + stride].toInt() and 255) * (1 - fx) + (data[i + stride + 1].toInt() and 255) * fx
    return top * (1 - fy) + low * fy
  }

  /** The same picture with half the width and height; `into` is used when it is large enough. */
  fun half(into: ByteArray?): Grey {
    val w = width / 2; val h = height / 2
    val out = if (into != null && into.size >= w * h) into else ByteArray(w * h)
    for (y in 0 until h) {
      var a = 2 * y * stride; var b = a + stride; var o = y * w
      for (x in 0 until w) {
        out[o++] = (((data[a].toInt() and 255) + (data[a + 1].toInt() and 255) + (data[b].toInt() and 255) + (data[b + 1].toInt() and 255) + 2) shr 2).toByte()
        a += 2; b += 2
      }
    }
    return Grey(out, w, w, h)
  }

  private fun middles(): IntArray = middles ?: run {
    val low = IntArray(across * down); val high = IntArray(across * down)
    for (by in 0 until down) for (bx in 0 until across) {
      var min = 255; var max = 0
      val endX = minOf(width, (bx + 1) * BLOCK)
      for (y in by * BLOCK until minOf(height, (by + 1) * BLOCK)) {
        var i = y * stride + bx * BLOCK
        for (x in bx * BLOCK until endX) {
          val v = data[i++].toInt() and 255
          if (v < min) min = v
          if (v > max) max = v
        }
      }
      low[by * across + bx] = min; high[by * across + bx] = max
    }
    IntArray(across * down) { at ->
      val bx = at % across; val by = at / across
      var min = 255; var max = 0
      for (y in maxOf(0, by - AROUND)..minOf(down - 1, by + AROUND)) for (x in maxOf(0, bx - AROUND)..minOf(across - 1, bx + AROUND)) {
        val i = y * across + x
        if (low[i] < min) min = low[i]
        if (high[i] > max) max = high[i]
      }
      if (max - min < LEAST_CONTRAST) -1 else (min + max) / 2
    }.also { middles = it }
  }

  /** Halfway between dark and light at this place. */
  fun middle(x: Double, y: Double): Int =
    middles()[(y.toInt() / BLOCK).coerceIn(0, down - 1) * across + (x.toInt() / BLOCK).coerceIn(0, across - 1)]

  /**
   * How far the outer edge of a corner mark lies from its middle in one direction: ink, paper, ink, and there it
   * ends. -1 when that is farther than `most`.
   */
  fun edge(x: Double, y: Double, dx: Double, dy: Double, most: Double, middle: Int, lightInk: Boolean): Double {
    var changes = 0; var ink = true
    var way = 0.0
    val step = maxOf(EDGE_STEP, most / 60)
    while (way < most) {
      way += step
      val v = at(x + way * dx, y + way * dy)
      val here = if (lightInk) v > middle else v < middle
      if (here != ink) {
        ink = here
        if (++changes == 3) return way - step / 2
      }
    }
    return -1.0
  }

  /** The ink of the picture: its dark parts, or with `lightInk` its light ones. */
  fun ink(lightInk: Boolean): BitMatrix {
    val middles = middles()
    val bits = BitMatrix(width, height)
    val row = BitArray(width)
    for (y in 0 until height) {
      row.clear()
      val start = y * stride
      val blocks = y / BLOCK * across
      var word = 0
      for (x in 0 until width) {
        val middle = middles[blocks + x / BLOCK]
        val v = data[start + x].toInt() and 255
        if (middle >= 0 && (if (lightInk) v > middle else v < middle)) word = word or (1 shl (x and 31))
        if (x and 31 == 31 || x == width - 1) {
          row.setBulk(x and 31.inv(), word)
          word = 0
        }
      }
      bits.setRow(y, row)
    }
    return bits
  }
}
