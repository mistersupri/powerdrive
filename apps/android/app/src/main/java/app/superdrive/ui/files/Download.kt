package app.superdrive.ui.files

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.webkit.URLUtil
import android.widget.Toast

/** Hands a file to the system download manager, with the session cookie that authorises it. */
fun enqueueDownload(context: Context, url: String, name: String, mime: String? = null, userAgent: String? = null) {
    try {
        val dm = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val job = DownloadManager.Request(Uri.parse(url)).setTitle(name)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name.ifBlank { URLUtil.guessFileName(url, null, mime) })
        mime?.let { job.setMimeType(it) }
        userAgent?.let { job.addRequestHeader("User-Agent", it) }
        app.superdrive.core.PrefsCookies(context).get(url)?.let { job.addRequestHeader("Cookie", it) }
        dm.enqueue(job)
        Toast.makeText(context, "Mengunduh $name", Toast.LENGTH_SHORT).show()
    } catch (e: Exception) {
        Toast.makeText(context, e.message ?: "Gagal mengunduh", Toast.LENGTH_LONG).show()
    }
}

@kotlinx.serialization.Serializable private data class ZipTicket(val path: String)

/**
 * Downloads files and folders. One file goes straight to the download manager. A folder, or several items, come as a ZIP the server builds on the fly
 * (a ZIP cannot span storages, so items from different storages become one ZIP each). The download manager only does plain GETs, so a ZIP of several items
 * is asked for with a short-lived ticket first.
 */
suspend fun downloadItems(context: Context, api: app.superdrive.core.Api, items: List<app.superdrive.core.FileEntry>) {
    if (items.isEmpty()) return
    val one = items.singleOrNull()
    if (one != null && !one.isFolder) { enqueueDownload(context, api.download(one), one.name, one.mimeType); return }
    try {
        for ((storageId, group) in items.groupBy { it.storageId }) {
            if (group.size == 1) {
                // A single folder: the server zips it behind its normal download address.
                enqueueDownload(context, api.download(group[0]), "${group[0].name}.zip", "application/zip")
            } else {
                val t: ZipTicket = api.post("/files/zip-ticket", kotlinx.serialization.json.buildJsonObject {
                    put("storageId", kotlinx.serialization.json.JsonPrimitive(storageId))
                    put("id", kotlinx.serialization.json.JsonArray(group.map { kotlinx.serialization.json.JsonPrimitive(it.id) }))
                })
                enqueueDownload(context, api.server.trimEnd('/') + t.path, "SuperDrive-${group.size}-item.zip", "application/zip")
            }
        }
    } catch (e: app.superdrive.core.ApiException) {
        Toast.makeText(context, e.message ?: "Gagal mengunduh", Toast.LENGTH_LONG).show()
    }
}
