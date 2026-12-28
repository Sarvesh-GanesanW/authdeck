package dev.authdeck.drawing

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Shader
import android.view.View
import expo.modules.core.interfaces.DoNotStrip
import kotlin.math.roundToInt

/** Paper with fine dots: one small picture with a dot in its middle, side by side over the whole view. */
class DotsView @DoNotStrip constructor(context: Context) : View(context) {
  /** From dot to dot. */
  var step = 0f
    set(value) {
      field = value
      forget()
    }
  var radius = 0f
    set(value) {
      field = value
      forget()
    }
  var color = 0
    set(value) {
      field = value
      forget()
    }

  private val paint = Paint()

  private fun forget() {
    paint.shader = null
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    val size = step.roundToInt()
    if (size <= 0) return
    if (paint.shader == null) {
      val dot = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
      val ink = Paint(Paint.ANTI_ALIAS_FLAG).also { it.color = color }
      Canvas(dot).drawCircle(size / 2f, size / 2f, radius, ink)
      paint.shader = BitmapShader(dot, Shader.TileMode.REPEAT, Shader.TileMode.REPEAT)
    }
    canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), paint)
  }

  override fun hasOverlappingRendering() = false
}
