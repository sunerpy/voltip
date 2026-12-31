package dev.voltip.rn

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * 保存二维码 (docs/dictation.md §40): Android 10 (API 29) and later take the image into the gallery
 * through MediaStore without a storage permission; Android 8 and 9 (API 26–28, the app's minimum
 * is 26) get the share sheet instead.
 */
class VoltipShareTest {
    @Test
    fun `the gallery from Android 10 and the share sheet before it`() {
        assertEquals(VoltipShare.ImageWay.SHARE, VoltipShare.imageWay(26))
        assertEquals(VoltipShare.ImageWay.SHARE, VoltipShare.imageWay(28))
        assertEquals(VoltipShare.ImageWay.GALLERY, VoltipShare.imageWay(29))
        assertEquals(VoltipShare.ImageWay.GALLERY, VoltipShare.imageWay(36))
    }

    @Test
    fun `the gallery folder is the app's own under Pictures`() {
        assertEquals("Pictures/Voltip", VoltipShare.GALLERY_FOLDER)
    }
}
