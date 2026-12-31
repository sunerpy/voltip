package dev.voltip.rn

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.MediaStore
import androidx.core.content.FileProvider
import java.io.File

/**
 * Files the app hands on: to the share sheet as a file in the cache, read by the share target
 * through the module's FileProvider (`res/xml/voltip_file_paths.xml`), or into the gallery.
 */
internal object VoltipShare {
    /** Where an image goes on this Android version. */
    enum class ImageWay {
        /** MediaStore takes it without a storage permission (Android 10+). */
        GALLERY,

        /** Before Android 10 the gallery needs a storage permission: the share sheet instead. */
        SHARE,
    }

    fun imageWay(sdk: Int): ImageWay = if (sdk >= Build.VERSION_CODES.Q) ImageWay.GALLERY else ImageWay.SHARE

    /**
     * The folder of the gallery the app's images go to, relative to the shared storage. "Pictures"
     * is `Environment.DIRECTORY_PICTURES`, written out: that field is not a constant, so a JVM unit
     * test reads it as null.
     */
    const val GALLERY_FOLDER = "Pictures/Voltip"

    /**
     * The share sheet for [bytes] as the file [name] of type [mime]. One file at a time: the
     * previous one's target has read it by now.
     */
    fun chooser(context: Context, name: String, bytes: ByteArray, mime: String): Intent {
        val dir = File(context.cacheDir, "exports").apply { mkdirs() }
        dir.listFiles()?.forEach { it.delete() }
        val file = File(dir, File(name).name)
        file.writeBytes(bytes)
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.voltip.fileprovider", file)
        val send = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, file.name)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        return Intent.createChooser(send, null)
    }

    /** [bytes] as the image [name] of type [mime] in the gallery's [GALLERY_FOLDER] (Android 10+,
     *  [imageWay]); a failure leaves no empty entry behind. */
    fun toGallery(context: Context, name: String, bytes: ByteArray, mime: String) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            throw IllegalStateException("the gallery takes an app's images from Android 10")
        }
        val resolver = context.contentResolver
        val pending = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, name)
            put(MediaStore.Images.Media.MIME_TYPE, mime)
            put(MediaStore.Images.Media.RELATIVE_PATH, GALLERY_FOLDER)
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        val uri = resolver.insert(collection, pending) ?: throw IllegalStateException("the gallery did not take the image")
        try {
            val out = resolver.openOutputStream(uri) ?: throw IllegalStateException("the gallery did not open the image")
            out.use { it.write(bytes) }
            resolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
        } catch (e: Exception) {
            resolver.delete(uri, null, null)
            throw e
        }
    }
}
