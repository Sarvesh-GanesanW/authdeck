package dev.authdeck.qr

import android.annotation.SuppressLint
import android.content.Context
import android.os.SystemClock
import android.util.Size
import android.view.ViewGroup
import android.view.WindowManager
import androidx.camera.core.CameraSelector
import androidx.camera.core.CameraState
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
import androidx.lifecycle.LiveData
import androidx.lifecycle.Observer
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
  private val onCamera by EventDispatcher<Map<String, Any>>()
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
  /** What JavaScript was last told about the camera; it starts out believing that there is one. */
  private var available = true

  private val comingAndGoing = LifecycleEventObserver { _, event ->
    if (event == Lifecycle.Event.ON_START || event == Lifecycle.Event.ON_STOP) update()
  }

  init {
    addView(preview, LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    hideFromPictures()
    owner = (appContext.currentActivity as? LifecycleOwner)?.also { it.lifecycle.addObserver(comingAndGoing) }
    update()
  }

  override fun onDetachedFromWindow() {
    owner?.lifecycle?.removeObserver(comingAndGoing)
    owner = null
    update()
    super.onDetachedFromWindow()
  }

  /**
   * Keeps what the camera shows out of screenshots and of the picture Android stores for the recent apps.
   * A Modal is a window of its own, which the app's block does not reach. It ends with its sheet, so this
   * is never undone. The app's own window belongs to SecureSheet, which draws a scanner only once it is blocked.
   */
  private fun hideFromPictures() {
    val window = rootView
    if (window === appContext.currentActivity?.window?.decorView) return
    val params = window.layoutParams as? WindowManager.LayoutParams ?: return
    params.flags = params.flags or WindowManager.LayoutParams.FLAG_SECURE
    context.getSystemService(WindowManager::class.java).updateViewLayout(window, params)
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

  private fun say(available: Boolean) {
    if (this.available == available) return
    this.available = available
    onCamera(mapOf("available" to available))
  }

  /** The camera from opening to closing. After `close` nothing of it is reported or kept. */
  private inner class Session(private val owner: LifecycleOwner) {
    @Volatile private var closed = false
    private var provider: ProcessCameraProvider? = null
    private var shown: Preview? = null
    private var read: ImageAnalysis? = null
    private var thread: ExecutorService? = null
    private var state: LiveData<CameraState>? = null
    private val watcher = Observer<CameraState> {
      // While another app has the camera, CameraX waits and opens it as soon as it is free.
      if (it.error != null) say(false) else if (it.type == CameraState.Type.OPEN) say(true)
    }

    fun open() {
      scope.launch {
        try {
          val provider = ProcessCameraProvider.awaitInstance(context)
          if (closed) return@launch
          bind(provider)
        } catch (cancelled: CancellationException) {
          throw cancelled
        } catch (_: Exception) {
          // There is no back camera, or the camera service refused: the person can type instead.
          if (!closed) say(false)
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
      val camera = provider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, shown, read)
      state = camera.cameraInfo.cameraState.also { it.observe(owner, watcher) }
    }

    fun close() {
      if (closed) return
      closed = true
      state?.removeObserver(watcher)
      read?.clearAnalyzer()
      provider?.unbind(*listOfNotNull(shown, read).toTypedArray())
      shown?.surfaceProvider = null
      thread?.shutdown()
      provider = null; shown = null; read = null; thread = null; state = null
    }

    /** Reads one picture after the other. The copy of a picture is written over by the next one and goes with the session. */
    private inner class Pictures : ImageAnalysis.Analyzer {
      private val reader = QrReader()
      private var grey = ByteArray(0)
      private var restUntil = 0L

      override fun analyze(image: ImageProxy) {
        val text = try {
          image.use {
            if (closed || SystemClock.uptimeMillis() < restUntil) return
            val brightness = it.planes[0]
            val bytes = brightness.buffer
            if (grey.size != bytes.remaining()) grey = ByteArray(bytes.remaining())
            bytes.get(grey)
            reader.read(grey, brightness.rowStride, it.width, it.height)
          }
        } catch (_: RuntimeException) {
          // Thrown here it would end the app. Whatever is wrong with this picture, the next one is read.
          null
        } ?: return
        restUntil = SystemClock.uptimeMillis() + REST_MS
        post { if (!closed) onCode(mapOf("text" to text)) }
      }
    }
  }
}
