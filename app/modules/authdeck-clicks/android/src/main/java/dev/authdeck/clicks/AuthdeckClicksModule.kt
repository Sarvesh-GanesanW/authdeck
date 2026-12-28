package dev.authdeck.clicks

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.SoundPool
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** As many sounds run at a time; one more ends the oldest. */
private const val MOST_AT_ONCE = 8

/** Short sounds that start at once. The contract is in modules/authdeck-clicks/index.ts. */
class AuthdeckClicksModule : Module() {
  // Starting a sound can take a few milliseconds. That happens on a thread of its own, so nobody waits for it.
  private val thread = HandlerThread("AuthdeckClicks", Process.THREAD_PRIORITY_AUDIO)
  private val queue by lazy { thread.start(); Handler(thread.looper) }

  private val pool = lazy {
    val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
    SoundPool.Builder().setMaxStreams(MOST_AT_ONCE).setAudioAttributes(attributes).build()
  }

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()
  private val audio by lazy { context.getSystemService(Context.AUDIO_SERVICE) as AudioManager }

  override fun definition() = ModuleDefinition {
    Name("AuthdeckClicks")

    AsyncFunction("load") { sounds: List<String>, promise: Promise ->
      queue.post {
        try {
          promise.resolve(sounds.map(::load))
        } catch (e: Exception) {
          promise.reject("ERR_CLICKS", "The sounds could not be loaded", e)
        }
      }
    }

    Function("play") { id: Int, volume: Float ->
      queue.post {
        if (audio.ringerMode == AudioManager.RINGER_MODE_NORMAL) pool.value.play(id, volume, volume, 1, 0, 1f)
      }
      Unit
    }

    OnDestroy {
      queue.post { if (pool.isInitialized()) pool.value.release() }
      thread.quitSafely()
    }
  }

  // Sounds that the program brings along are found by their name only.
  @SuppressLint("DiscouragedApi")
  private fun load(sound: String): Int {
    val id = context.resources.getIdentifier(sound, "raw", context.packageName)
    return if (id == 0) 0 else pool.value.load(context, id, 1)
  }
}
