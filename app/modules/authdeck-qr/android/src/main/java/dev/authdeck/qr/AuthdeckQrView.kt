package dev.authdeck.qr

import android.annotation.SuppressLint
import android.content.Context
import android.os.SystemClock
import android.util.Size
import android.view.ViewGroup
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.view.PreviewView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** The size of the pictures that are read. Larger ones cost time and show no code that this size does not. */
private val PICTURE = Size(1280, 960)
/** How long nothing more is read after a code was handed over, so that JavaScript can say that it is taken. */
private const val REST_MS = 300L

/**
 * The picture of the back camera, read for QR codes. Everything here runs on the main thread, except the
 * reading of a picture, which has a thread of its own for as long as the camera is open.
 */
@SuppressLint("ViewConstructor")
class AuthdeckQrView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  // React Native does not lay out what Android adds inside; the preview needs it when it gets its size.
  override val shouldUseAndroidLayout = true

  private val onCode by EventDispatcher<Map<String, Any>>()
  private val scope = CoroutineScope(Dispatchers.Main + SupervisorJob())
  private val preview = PreviewView(context).apply {
    // A plain view that moves with the sheet around it; the faster kind is a window of its own.
    implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    scaleType = PreviewView.ScaleType.FILL_CENTER
  }

  var reading = false
    set(value) {
      if (field == value) return
      field = value
      update()
    }

  /** The activity whose coming and going decides about the camera, while this view is on the screen. */
  private var owner: LifecycleOwner? = null
  private var session: Session? = null

  private val comingAndGoing = LifecycleEventObserver { _, event ->
    if (event == Lifecycle.Event.ON_START || event == Lifecycle.Event.ON_STOP) update()
  }

  init {
    addView(preview, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    owner = (appContext.currentActivity as? LifecycleOwner)?.also { it.lifecycle.addObserver(comingAndGoing) }
    update()
  }

  override fun onDetachedFromWindow() {
    owner?.lifecycle?.removeObserver(comingAndGoing)
    owner = null
    update()
    super.onDetachedFromWindow()
  }

  /** The view is gone for good. */
  fun leave() {
    owner?.lifecycle?.removeObserver(comingAndGoing)
    owner = null
    update()
    scope.cancel()
  }

  /** Opens or closes the camera, whichever is right now. */
  private fun update() {
    val here = owner?.takeIf { reading && it.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) }
    if (here == null) {
      session?.close()
      session = null
    } else if (session == null) {
      session = Session(here).also { it.open() }
    }
  }

  /** The camera from opening to closing. After `close` nothing of it is reported or kept. */
  private inner class Session(private val owner: LifecycleOwner) {
    @Volatile private var closed = false
    private var provider: ProcessCameraProvider? = null
    private var shown: Preview? = null
    private var read: ImageAnalysis? = null
    private var thread: ExecutorService? = null

    fun open() {
      scope.launch {
        try {
          val provider = ProcessCameraProvider.awaitInstance(context)
          if (closed) return@launch
          bind(provider)
        } catch (cancelled: CancellationException) {
          throw cancelled
        } catch (_: Exception) {
          // No back camera, or another app has it: the place stays empty, and the person can type instead.
          close()
        }
      }
    }

    private fun bind(provider: ProcessCameraProvider) {
      val thread = Executors.newSingleThreadExecutor { Thread(it, "authdeck-qr").apply { isDaemon = true } }.also { thread = it }
      val shown = Preview.Builder().build().also { shown = it }
      shown.surfaceProvider = preview.surfaceProvider
      val read = ImageAnalysis.Builder()
        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
        .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888)
        .setResolutionSelector(
          ResolutionSelector.Builder()
            .setResolutionStrategy(ResolutionStrategy(PICTURE, ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER))
            .build()
        )
        .build()
        .also { read = it }
      read.setAnalyzer(thread, Pictures())
      this.provider = provider
      provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, shown, read)
    }

    fun close() {
      if (closed) return
      closed = true
      read?.clearAnalyzer()
      provider?.unbind(*listOfNotNull(shown, read).toTypedArray())
      shown?.surfaceProvider = null
      thread?.shutdown()
      provider = null; shown = null; read = null; thread = null
    }

    /** Reads one picture after the other. The copy of a picture is written over by the next one and goes with the session. */
    private inner class Pictures : ImageAnalysis.Analyzer {
      private val reader = QrReader()
      private var grey = ByteArray(0)
      private var restUntil = 0L

      override fun analyze(image: ImageProxy) {
        val text = image.use {
          if (closed || SystemClock.uptimeMillis() < restUntil) return
          val brightness = it.planes[0]
          val bytes = brightness.buffer
          if (grey.size != bytes.remaining()) grey = ByteArray(bytes.remaining())
          bytes.get(grey)
          reader.read(grey, brightness.rowStride, it.width, it.height)
        } ?: return
        restUntil = SystemClock.uptimeMillis() + REST_MS
        post { if (!closed) onCode(mapOf("text" to text)) }
      }
    }
  }
}
