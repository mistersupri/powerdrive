package app.superdrive.ui.files

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.webkit.URLUtil
import android.widget.Toast

/** Hands a file to the system download manager, with the session cookie that authorises it. */
fun enqueueDownload(context: Context, url: String, name: String, mime: String? = null, userAgent: String? = null, quiet: Boolean = false) {
    try {
        val dm = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val job = DownloadManager.Request(Uri.parse(url)).setTitle(name)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name.ifBlank { URLUtil.guessFileName(url, null, mime) })
        mime?.let { job.setMimeType(it) }
        userAgent?.let { job.addRequestHeader("User-Agent", it) }
        app.superdrive.core.PrefsCookies(context).get(url)?.let { job.addRequestHeader("Cookie", it) }
        dm.enqueue(job)
        if (!quiet) Toast.makeText(context, "Mengunduh $name", Toast.LENGTH_SHORT).show()
    } catch (e: Exception) {
        Toast.makeText(context, e.message ?: "Gagal mengunduh", Toast.LENGTH_LONG).show()
    }
}


@kotlinx.serialization.Serializable data class DlFile(val id: String, val name: String? = null, val size: Long? = null)
/** What a download holds, from the server's walk: how many files, how big, and how it would split. */
@kotlinx.serialization.Serializable data class DlPlan(
    val planId: String = "", val files: Int = 0, val folders: Int = 0, val bytes: Long = 0, val unknownSizes: Int = 0, val truncated: Boolean = false,
    val zipBytes: Long? = null, val parts: Map<String, Int> = emptyMap(), val fileList: List<DlFile>? = null,
)
@kotlinx.serialization.Serializable data class DlPart(val path: String, val name: String, val bytes: Long? = null, val files: Int = 0)
@kotlinx.serialization.Serializable private data class DlTickets(val path: String = "", val name: String = "", val parts: List<DlPart> = emptyList())

/** How the person wants it: one ZIP, a ZIP in parts of up to [partBytes], or each file on its own. */
sealed interface DlChoice {
    data object Zip : DlChoice
    data class Parts(val partBytes: Long) : DlChoice
    data object Files : DlChoice
}

val DL_PART_SIZES = listOf(500L, 1024L, 2048L, 4096L).map { it * 1024 * 1024 }

/** "20261220-143205" on the phone's own clock: part of the ZIP's name. */
fun downloadStamp(): String = java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.US).format(java.util.Date())

/** A single file goes straight to the download manager; a folder or several items ask how first. */
fun needsDownloadChoice(items: List<app.superdrive.core.FileEntry>) = items.size > 1 || items.firstOrNull()?.isFolder == true

suspend fun fetchDownloadPlan(api: app.superdrive.core.Api, storageId: String, ids: List<String>): DlPlan = api.post("/files/download-plan", kotlinx.serialization.json.buildJsonObject {
    put("storageId", kotlinx.serialization.json.JsonPrimitive(storageId)); put("id", kotlinx.serialization.json.JsonArray(ids.map { kotlinx.serialization.json.JsonPrimitive(it) }))
})

/**
 * Starts the download the person chose. ZIPs are asked for with a ticket (the download manager only does plain GETs) and named
 * SuperDrive_{folder}_{date-time}.zip; the server says how many parts there are.
 */
suspend fun startDownload(context: Context, api: app.superdrive.core.Api, items: List<app.superdrive.core.FileEntry>, label: String, plan: DlPlan?, choice: DlChoice) {
    if (items.isEmpty()) return
    try {
        val storageId = items.first().storageId
        if (choice is DlChoice.Files) {
            val list = plan?.fileList ?: return
            list.forEach { f -> enqueueDownload(context, api.url("/files/$storageId/${f.id}/download"), f.name ?: "file", null, quiet = true) }
            Toast.makeText(context, "Mengunduh ${list.size} file satu per satu", Toast.LENGTH_LONG).show(); return
        }
        val t: DlTickets = api.post("/files/zip-ticket", kotlinx.serialization.json.buildJsonObject {
            put("storageId", kotlinx.serialization.json.JsonPrimitive(storageId))
            put("id", kotlinx.serialization.json.JsonArray(items.map { kotlinx.serialization.json.JsonPrimitive(it.id) }))
            put("label", kotlinx.serialization.json.JsonPrimitive(label)); put("stamp", kotlinx.serialization.json.JsonPrimitive(downloadStamp()))
            plan?.planId?.takeIf { it.isNotEmpty() }?.let { put("planId", kotlinx.serialization.json.JsonPrimitive(it)) }
            if (choice is DlChoice.Parts) put("partBytes", kotlinx.serialization.json.JsonPrimitive(choice.partBytes))
        })
        val parts = t.parts.ifEmpty { listOf(DlPart(t.path, t.name)) }
        parts.forEach { enqueueDownload(context, api.server.trimEnd('/') + it.path, it.name, "application/zip", quiet = parts.size > 1) }
        if (parts.size > 1) Toast.makeText(context, "Mengunduh ${parts.size} bagian ZIP", Toast.LENGTH_LONG).show()
    } catch (e: app.superdrive.core.ApiException) {
        Toast.makeText(context, e.message ?: "Gagal mengunduh", Toast.LENGTH_LONG).show()
    }
}

/** Downloads without asking (items from several storages in the gallery, for instance): one ZIP per storage, named after [label]. */
suspend fun downloadItems(context: Context, api: app.superdrive.core.Api, items: List<app.superdrive.core.FileEntry>, label: String = "Unduhan") {
    if (items.isEmpty()) return
    val one = items.singleOrNull()
    if (one != null && !one.isFolder) { enqueueDownload(context, api.download(one), one.name, one.mimeType); return }
    for ((_, group) in items.groupBy { it.storageId }) startDownload(context, api, group, if (group.size == 1 && group[0].isFolder) group[0].name else label, null, DlChoice.Zip)
}
