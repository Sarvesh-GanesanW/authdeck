package dev.authdeck.drawing

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.util.LruCache
import android.view.View
import androidx.core.graphics.PathParser
import expo.modules.core.interfaces.DoNotStrip

/** The grid the outlines are drawn on. */
private const val GRID = 24f

/** A sign: one thin line in one colour. */
class SignView @DoNotStrip constructor(context: Context) : View(context) {
  /** The line as path data on a grid of 24 by 24. */
  var outline = ""
    set(value) {
      field = value
      invalidate()
    }
  /** Its thickness on that grid. */
  var pen = 1.65f
    set(value) {
      field = value
      invalidate()
    }
  var color = 0
    set(value) {
      field = value
      paint.color = value
      invalidate()
    }

  private val paint = Paint()

  override fun onDraw(canvas: Canvas) {
    val size = minOf(width, height)
    if (size > 0 && outline.isNotEmpty()) canvas.drawBitmap(Signs.mask(outline, size, pen), 0f, 0f, paint)
  }

  /** One line and nothing over it: it fades without a layer of its own. */
  override fun hasOverlappingRendering() = false
}

/**
 * The signs drawn so far. A page shows the same few many times, so each is painted once for its size. It is
 * a mask without a colour, which the phone's graphics fill in.
 */
private object Signs {
  private data class Sign(val outline: String, val size: Int, val pen: Float)

  private const val KEEP_BYTES = 1 shl 20

  private val masks = object : LruCache<Sign, Bitmap>(KEEP_BYTES) {
    override fun create(sign: Sign) = paint(sign)
    override fun sizeOf(sign: Sign, mask: Bitmap) = mask.allocationByteCount
  }

  fun mask(outline: String, size: Int, pen: Float): Bitmap = masks.get(Sign(outline, size, pen))

  private fun paint(sign: Sign): Bitmap {
    val mask = Bitmap.createBitmap(sign.size, sign.size, Bitmap.Config.ALPHA_8)
    val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeCap = Paint.Cap.ROUND
      strokeJoin = Paint.Join.ROUND
      strokeWidth = sign.pen
    }
    Canvas(mask).apply {
      scale(sign.size / GRID, sign.size / GRID)
      drawPath(PathParser.createPathFromPathData(spaced(sign.outline)), line)
    }
    return mask
  }
}

/**
 * The outline with a space after every number. The two flags of an arc may be written without one
 * ("a3 2.5 0 016 0"), and PathParser would take them and what follows for one number.
 */
private fun spaced(outline: String): String {
  val out = StringBuilder(outline.length * 2)
  var inArc = false
  var number = 0
  var at = 0
  while (at < outline.length) {
    val from = at++
    val c = outline[from]
    when {
      c.isLetter() -> {
        inArc = c == 'a' || c == 'A'
        number = 0
        out.append(c)
      }
      c == ' ' || c == ',' -> Unit
      else -> {
        if (!inArc || number % 7 !in 3..4) {
          var point = c == '.'
          while (at < outline.length && (outline[at].isDigit() || (outline[at] == '.' && !point))) {
            if (outline[at] == '.') point = true
            at++
          }
        }
        out.append(outline, from, at).append(' ')
        number++
      }
    }
  }
  return out.toString()
}
