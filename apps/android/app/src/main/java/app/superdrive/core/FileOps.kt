package app.superdrive.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.UUID

@Serializable data class ShareLink(val id: String, val url: String, val role: String = "VIEWER", val name: String = "", val hasPassword: Boolean = false, val expiresAt: String? = null, val title: String? = null)
@Serializable data class Activity(val id: String, val action: String, val actor: String = "", val at: String = "", val meta: JsonObject = JsonObject(emptyMap()))
@Serializable data class MetaRow(val k: String, val v: String)
@Serializable data class MetaGroup(val title: String, val rows: List<MetaRow> = emptyList())
@Serializable data class FolderStats(val files: Int = 0, val folders: Int = 0, val bytes: Long = 0, val truncated: Boolean = false)
@Serializable data class Comment(val id: String, val body: String, val authorName: String = "", val createdAt: String = "", val mine: Boolean = false)

@Serializable data class DriveOwner(val name: String = "", val email: String = "")
/** Google Drive extras for one file: who owns it and where Google's editor opens it. drive is false for other storages. */
@Serializable data class DriveInfo(val drive: Boolean = false, val ownedByMe: Boolean = true, val owner: DriveOwner? = null, val canCopy: Boolean = true, val canEdit: Boolean = false, val editUrl: String? = null)

/** Which Google editor a file opens in, as a label for the menu; null when none fits. */
fun googleEditorLabel(f: FileEntry): String? {
    if (f.isFolder) return null
    val ext = f.name.substringAfterLast('.', "").lowercase(); val mime = f.mimeType.orEmpty()
    return when {
        mime == "application/vnd.google-apps.document" || ext in setOf("doc", "docx", "odt", "rtf") -> "Google Dokumen"
        mime == "application/vnd.google-apps.spreadsheet" || ext in setOf("xls", "xlsx", "ods", "csv") -> "Google Spreadsheet"
        mime == "application/vnd.google-apps.presentation" || ext in setOf("ppt", "pptx", "odp") -> "Google Slide"
        else -> null
    }
}

/** Everything a person can do to a file or folder. Each call is one request; the server decides what is allowed. */
class FileOps(private val api: Api) {
    suspend fun rename(f: FileEntry, name: String) { api.send("POST", "/files/rename", buildJsonObject { put("storageId", f.storageId); put("fileId", f.id); put("name", name) }) }
    /** A new Markdown ("markdown") or plain-text ("text") document in a folder. Without a name the server picks "Dokumen baru.md" / "Catatan baru.txt" and numbers a taken name. */
    suspend fun newDocument(storageId: String, parentId: String, kind: String, name: String): FileEntry =
        api.post("/files/new-document", buildJsonObject { put("storageId", storageId); put("parentId", parentId); put("kind", kind); if (name.isNotBlank()) put("name", name.trim()) })
    /** The current state of a file as the server lists it (same id, or the same name if the id changed), or null when it is gone. */
    suspend fun listOne(f: FileEntry): FileEntry? =
        api.get<FileListing>("/files?storageId=${f.storageId}&folderId=${java.net.URLEncoder.encode(f.parentId ?: "root", "UTF-8")}&limit=1000").items.let { l -> l.firstOrNull { it.id == f.id } ?: l.firstOrNull { it.name == f.name && !it.isFolder } }
    /** Replaces a document's text. [version] is the one the editor opened; the server refuses (STALE_VERSION) when the file changed since. Null overwrites. */
    suspend fun saveText(f: FileEntry, text: String, version: String?): FileEntry =
        api.put("/files/${f.storageId}/${f.id}/text", buildJsonObject { put("text", text); if (version != null) put("expectVersion", version) })
    /** Creates the folders of a list (one name per line, indented lines are subfolders). Returns how many were created and how many already existed. */
    suspend fun newFolders(storageId: String, parentId: String, text: String): Pair<Int, Int> {
        val r: FolderBatchResult = api.post("/files/folders/batch", buildJsonObject { put("storageId", storageId); put("parentId", parentId); put("text", text) })
        return r.created to r.existing
    }
    /** Copies next to the originals (copies are transfer jobs and get a free name, "foto (2).jpg"). */
    suspend fun duplicate(items: List<FileEntry>) {
        require(items.isNotEmpty())
        api.send("POST", "/files/duplicate", buildJsonObject { put("storageId", items.first().storageId); put("fileIds", JsonArray(items.map { JsonPrimitive(it.id) })) })
    }
    /** Bulk rename. With dryRun it only reports what would happen and which items clash. */
    suspend fun renameMany(items: List<FileEntry>, rule: RenameRule, dryRun: Boolean): RenameResult = api.post("/files/rename-batch", buildJsonObject {
        put("storageId", items.first().storageId); put("fileIds", JsonArray(items.map { JsonPrimitive(it.id) })); put("dryRun", dryRun)
        put("rule", buildJsonObject {
            if (rule.find.isNotEmpty()) { put("find", rule.find); put("replace", rule.replace) }
            put("casing", rule.casing); put("prefix", rule.prefix); put("suffix", rule.suffix)
            if (rule.numbering != "off") put("numbering", buildJsonObject { put("start", rule.start); put("step", 1); put("pad", rule.pad); put("where", rule.numbering); put("sep", " ") })
        })
    })
    /** Moves to the trash (recoverable), not a permanent delete. */
    suspend fun trash(f: FileEntry) { api.send("DELETE", "/files/${f.storageId}/${f.id}") }
    suspend fun star(f: FileEntry, on: Boolean) { api.send("POST", "/files/${f.storageId}/${f.id}/star", buildJsonObject { put("starred", on) }) }
    suspend fun newFolder(storageId: String, parentId: String, name: String) { api.send("POST", "/files/folders", buildJsonObject { put("storageId", storageId); put("parentId", parentId); put("name", name) }) }

    /** Copy or move: always a transfer job on the server, so it is tracked on the Transfer tab. */
    suspend fun transfer(type: String, items: List<FileEntry>, destStorageId: String, destFolderId: String) {
        require(items.isNotEmpty())
        api.send("POST", "/transfers", buildJsonObject {
            put("type", type)
            put("source", buildJsonObject { put("storageId", items.first().storageId); put("fileIds", JsonArray(items.map { JsonPrimitive(it.id) })) })
            put("destination", buildJsonObject { put("storageId", destStorageId); put("folderId", destFolderId) })
            put("conflictPolicy", "RENAME"); put("idempotencyKey", UUID.randomUUID().toString())
        })
    }

    suspend fun createShare(items: List<FileEntry>, role: String, expiresInDays: Int?, password: String?, title: String?): ShareLink =
        api.post("/shares", buildJsonObject {
            put("storageId", items.first().storageId)
            if (items.size == 1) put("fileId", items.first().id) else put("fileIds", JsonArray(items.map { JsonPrimitive(it.id) }))
            put("role", role)
            put("expiresInDays", expiresInDays?.let { JsonPrimitive(it) } ?: JsonNull)
            put("password", password?.takeIf { it.isNotBlank() }?.let { JsonPrimitive(it) } ?: JsonNull)
            put("title", title?.takeIf { it.isNotBlank() }?.let { JsonPrimitive(it) } ?: JsonNull)
        })

    /** Gives a folder a colour of the person's own choosing (only they see it); blue is the default. */
    suspend fun setColor(f: FileEntry, color: String) { api.send("PUT", "/files/${f.storageId}/${f.id}/color", buildJsonObject { put("color", color) }) }
    suspend fun driveInfo(f: FileEntry): DriveInfo = api.get("/files/${f.storageId}/${f.id}/drive")
    /** Copies something another person owns into this account's own Drive, so the copy is theirs. */
    suspend fun claim(f: FileEntry) { api.send("POST", "/files/${f.storageId}/${f.id}/claim", buildJsonObject { }) }

    /** EXIF and video details; empty for other files. */
    suspend fun metadata(f: FileEntry): List<MetaGroup> = api.get("/files/${f.storageId}/${f.id}/metadata")
    suspend fun stats(f: FileEntry): FolderStats = api.get("/files/${f.storageId}/${f.id}/stats")
    suspend fun activity(f: FileEntry): List<Activity> = api.get("/files/${f.storageId}/${f.id}/activity")
    suspend fun comments(f: FileEntry): List<Comment> = api.get("/files/${f.storageId}/${f.id}/comments")
    suspend fun addComment(f: FileEntry, body: String): List<Comment> = api.post("/files/${f.storageId}/${f.id}/comments", buildJsonObject { put("body", body) })
    suspend fun tags(f: FileEntry): List<String> = api.get("/files/${f.storageId}/${f.id}/tags")
    suspend fun addTag(f: FileEntry, tag: String): List<String> = api.post("/files/${f.storageId}/${f.id}/tags", buildJsonObject { put("tag", tag) })
}
