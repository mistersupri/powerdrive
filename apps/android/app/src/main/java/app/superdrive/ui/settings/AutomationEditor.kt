package app.superdrive.ui.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.superdrive.core.Api
import app.superdrive.core.ApiException
import app.superdrive.core.AutomationItem
import app.superdrive.core.Storage
import app.superdrive.ui.design.BtnKind
import app.superdrive.ui.design.Lu
import app.superdrive.ui.design.SdButton
import app.superdrive.ui.design.SdField
import app.superdrive.ui.design.SdSwitch
import app.superdrive.ui.design.pressable
import app.superdrive.ui.files.ConfirmDialog
import app.superdrive.ui.files.FolderPickerDialog
import app.superdrive.ui.theme.sd
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

private fun JsonObject.s(k: String) = this[k]?.jsonPrimitive?.contentOrNull
private fun JsonObject.b(k: String) = this[k]?.jsonPrimitive?.contentOrNull == "true"

/** One step of an automation while it is being edited. Only the fields of its own type are used. */
private class StepDraft(
    type: String = "move", storageId: String? = null, folderId: String? = null, label: String = "", mirror: Boolean = false, tag: String = "", message: String = "", url: String = "", secret: String = "",
) {
    var type by mutableStateOf(type); var storageId by mutableStateOf(storageId); var folderId by mutableStateOf(folderId); var label by mutableStateOf(label)
    var mirror by mutableStateOf(mirror); var tag by mutableStateOf(tag); var message by mutableStateOf(message); var url by mutableStateOf(url); var secret by mutableStateOf(secret)
    fun json(): JsonObject = buildJsonObject {
        put("type", type)
        when (type) {
            "move", "copy" -> { put("storageId", storageId ?: ""); put("folderId", folderId ?: ""); if (label.isNotBlank()) put("label", label); if (type == "copy") put("mirror", mirror) }
            "tag" -> put("tag", tag.trim())
            "notify" -> if (message.isNotBlank()) put("message", message.trim())
            "webhook" -> { put("url", url.trim()); if (secret.isNotBlank()) put("secret", secret) }
        }
    }
    fun problem(): String? = when (type) {
        "move", "copy" -> if (storageId == null || folderId == null) "Pilih folder tujuan untuk langkah “${STEP_LABEL[type]}”." else null
        "tag" -> if (tag.isBlank()) "Isi nama tag." else null
        "webhook" -> if (!url.trim().startsWith("http")) "Alamat webhook harus diawali http:// atau https://." else null
        else -> null
    }
}

private val STEP_TYPES = listOf("move", "copy", "tag", "star", "trash", "notify", "webhook")
private val STEP_LABEL = mapOf("move" to "Pindahkan", "copy" to "Salin", "tag" to "Beri tag", "star" to "Beri bintang", "trash" to "Ke sampah", "notify" to "Notifikasi", "webhook" to "Webhook")
private val EVERY = listOf("minutes" to "Menit", "hourly" to "Tiap jam", "daily" to "Harian", "weekly" to "Mingguan")
private val EVENTS = listOf("upload.failed" to "Unggahan gagal", "transfer.failed" to "Transfer gagal", "transfer.completed" to "Transfer selesai", "share.opened" to "Tautan dibuka")
private val DAYS = listOf("Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab")
private val KINDS = listOf("image" to "Foto", "video" to "Video", "audio" to "Audio", "pdf" to "PDF", "document" to "Dokumen", "archive" to "Arsip")

@Composable
private fun Chips(options: List<Pair<String, String>>, selected: String?, onPick: (String) -> Unit) {
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        options.forEach { (k, l) -> FilterChip(selected = k == selected, onClick = { onPick(k) }, label = { Text(l) }) }
    }
}

@Composable
private fun Section(title: String, content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
    val c = MaterialTheme.sd
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(c.surface).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall, color = c.ink); content()
    }
}

/**
 * Create or change an automation: what starts it, where it looks, which files qualify and what it does. [item] is null for a new one. The server checks everything
 * again (access to the folders, limits), so its message is shown as is when something is refused.
 */
@Composable
fun AutomationEditor(api: Api, item: AutomationItem?, onDone: (changed: Boolean) -> Unit, say: (String) -> Unit) {
    val c = MaterialTheme.sd; val scope = rememberCoroutineScope()
    val t = item?.trigger ?: JsonObject(emptyMap()); val cond = item?.conditions ?: JsonObject(emptyMap())
    var name by remember { mutableStateOf(item?.name ?: "") }
    var kind by remember { mutableStateOf(t.s("type") ?: "file.created") }
    var every by remember { mutableStateOf(t.s("every") ?: "daily") }; var n by remember { mutableStateOf(t.s("n") ?: "15") }
    var at by remember { mutableStateOf(t.s("at") ?: "02:00") }; var weekday by remember { mutableStateOf(t.s("weekday") ?: "1") }
    var event by remember { mutableStateOf(t.s("event") ?: "upload.failed") }
    var storageId by remember { mutableStateOf(item?.storageId) }; var folderId by remember { mutableStateOf(item?.folderId) }
    var place by remember { mutableStateOf(listOfNotNull(item?.storageName, item?.folderPath?.takeIf { it != "/" }).joinToString("")) }
    var recursive by remember { mutableStateOf(item?.recursive ?: true) }
    var cName by remember { mutableStateOf(cond.s("name") ?: "") }
    var cExt by remember { mutableStateOf((cond["ext"] as? JsonArray)?.joinToString(", ") { it.jsonPrimitive.content } ?: "") }
    var cKinds by remember { mutableStateOf((cond["kinds"] as? JsonArray)?.map { it.jsonPrimitive.content }?.toSet() ?: emptySet()) }
    var cOlder by remember { mutableStateOf(cond.s("olderThanDays") ?: "") }
    var cMinMb by remember { mutableStateOf(cond.s("minSize")?.toLongOrNull()?.let { (it / 1_048_576L).toString() } ?: "") }
    val steps = remember { mutableStateListOf<StepDraft>().also { l -> item?.actions?.forEach { a -> l.add(StepDraft(a.s("type") ?: "star", a.s("storageId"), a.s("folderId"), a.s("label") ?: "", a.b("mirror"), a.s("tag") ?: "", a.s("message") ?: "", a.s("url") ?: "", "")) }; if (l.isEmpty()) l.add(StepDraft()) } }
    var storages by remember { mutableStateOf<List<Storage>>(emptyList()) }
    var pickFor by remember { mutableStateOf<Any?>(null) } // "where" or a StepDraft
    var busy by remember { mutableStateOf(false) }; var error by remember { mutableStateOf<String?>(null) }; var confirmDelete by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { try { storages = api.get<List<Storage>>("/storages") } catch (_: ApiException) {} }
    val needsPlace = kind != "event"

    fun problem(): String? {
        if (name.isBlank()) return "Beri nama otomasi."
        if (needsPlace && (storageId == null || folderId == null)) return "Pilih folder yang dipantau."
        if (kind == "schedule" && every == "minutes" && (n.toIntOrNull() ?: 0) !in 5..1440) return "Interval menit antara 5 dan 1440."
        if (kind == "schedule" && (every == "daily" || every == "weekly") && !Regex("^([01]\\d|2[0-3]):[0-5]\\d$").matches(at)) return "Jam harus berformat HH:MM, mis. 02:00."
        if (steps.isEmpty()) return "Tambahkan minimal satu langkah."
        return steps.firstNotNullOfOrNull { it.problem() }
    }
    fun body() = buildJsonObject {
        put("name", name.trim()); put("enabled", item?.enabled ?: true)
        if (needsPlace) { put("storageId", storageId); put("folderId", folderId); put("recursive", recursive) }
        put("trigger", buildJsonObject {
            put("type", kind)
            if (kind == "schedule") { put("every", every); if (every == "minutes") put("n", n.toInt()); if (every == "daily" || every == "weekly") put("at", at); if (every == "weekly") put("weekday", weekday.toInt()) }
            if (kind == "event") put("event", event)
        })
        put("conditions", buildJsonObject {
            if (cName.isNotBlank()) put("name", cName.trim())
            val ext = cExt.split(",", " ").map { it.trim().trimStart('.').lowercase() }.filter { it.isNotEmpty() }; if (ext.isNotEmpty()) put("ext", buildJsonArray { ext.forEach { add(JsonPrimitive(it)) } })
            if (cKinds.isNotEmpty()) put("kinds", buildJsonArray { cKinds.forEach { add(JsonPrimitive(it)) } })
            cOlder.toIntOrNull()?.let { put("olderThanDays", it) }; cMinMb.toLongOrNull()?.let { put("minSize", it * 1_048_576L) }
        })
        put("actions", buildJsonArray { steps.forEach { add(it.json()) } })
    }
    fun save() {
        problem()?.let { error = it; return }
        scope.launch {
            busy = true; error = null
            try { if (item == null) api.send("POST", "/automations", body()) else api.send("PUT", "/automations/${item.id}", body()); say(if (item == null) "Otomasi dibuat" else "Otomasi disimpan"); onDone(true) }
            catch (e: ApiException) { error = e.message } finally { busy = false }
        }
    }

    Dialog(onDismissRequest = { if (!busy) onDone(false) }, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        Surface(Modifier.fillMaxSize(), color = c.canvas) {
            Column(Modifier.fillMaxSize()) {
                Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 16.dp, top = 12.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(44.dp).clip(RoundedCornerShape(50)).pressable(onClick = { if (!busy) onDone(false) }, shape = RoundedCornerShape(50)), contentAlignment = Alignment.Center) { Icon(Lu.X, "Tutup", tint = c.ink, modifier = Modifier.size(22.dp)) }
                    Text(if (item == null) "Otomasi baru" else "Ubah otomasi", Modifier.weight(1f).padding(start = 4.dp), style = MaterialTheme.typography.titleMedium, color = c.ink)
                    SdButton("Simpan", { save() }, busy = busy, enabled = !busy)
                }
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                    error?.let { Text(it, Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(c.dangerSoft).padding(12.dp), style = MaterialTheme.typography.bodySmall, color = c.dangerInk) }
                    Section("Nama") { SdField(name, { name = it }, "Mis. Rapikan unduhan") }
                    Section("Kapan berjalan") {
                        Chips(listOf("file.created" to "File baru masuk", "schedule" to "Terjadwal", "event" to "Saat peristiwa"), kind) { kind = it }
                        when (kind) {
                            "schedule" -> {
                                Chips(EVERY, every) { every = it }
                                if (every == "minutes") SdField(n, { n = it.filter(Char::isDigit).take(4) }, "Setiap berapa menit", keyboard = KeyboardType.Number, supporting = "5 sampai 1440")
                                if (every == "daily" || every == "weekly") SdField(at, { at = it.take(5) }, "Jam (HH:MM)", supporting = "Waktu server")
                                if (every == "weekly") Chips(DAYS.mapIndexed { i, d -> i.toString() to d }, weekday) { weekday = it }
                            }
                            "event" -> Chips(EVENTS, event) { event = it }
                        }
                    }
                    if (needsPlace) Section("Folder yang dipantau") {
                        Text(place.ifBlank { "Belum dipilih" }, style = MaterialTheme.typography.bodyMedium, color = if (place.isBlank()) c.faint else c.ink)
                        SdButton(if (place.isBlank()) "Pilih folder" else "Ganti folder", { pickFor = "where" }, kind = BtnKind.Secondary, icon = Lu.Folder)
                        Row(verticalAlignment = Alignment.CenterVertically) { Text("Termasuk subfolder", Modifier.weight(1f), color = c.ink); SdSwitch(recursive, onChange = { recursive = it }) }
                    }
                    if (kind != "event") Section("Hanya file yang…") {
                        SdField(cName, { cName = it }, "Namanya mengandung", supporting = "Kosong = semua nama")
                        SdField(cExt, { cExt = it }, "Ekstensi", supporting = "Pisahkan dengan koma, mis. jpg, png")
                        Text("Jenis", style = MaterialTheme.typography.labelMedium, color = c.muted)
                        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) { KINDS.forEach { (k, l) -> FilterChip(selected = k in cKinds, onClick = { cKinds = if (k in cKinds) cKinds - k else cKinds + k }, label = { Text(l) }) } }
                        SdField(cOlder, { cOlder = it.filter(Char::isDigit).take(5) }, "Lebih lama dari (hari)", keyboard = KeyboardType.Number)
                        SdField(cMinMb, { cMinMb = it.filter(Char::isDigit).take(7) }, "Ukuran minimal (MB)", keyboard = KeyboardType.Number)
                    }
                    Section("Lakukan") {
                        steps.forEachIndexed { i, st ->
                            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(c.surface2).padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text("Langkah ${i + 1}", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, color = c.muted)
                                    if (steps.size > 1) Box(Modifier.size(36.dp).clip(RoundedCornerShape(50)).pressable(onClick = { steps.remove(st) }, shape = RoundedCornerShape(50)), contentAlignment = Alignment.Center) { Icon(Lu.Trash, "Hapus langkah", tint = c.dangerInk, modifier = Modifier.size(18.dp)) }
                                }
                                Chips(STEP_TYPES.map { it to STEP_LABEL.getValue(it) }, st.type) { st.type = it }
                                when (st.type) {
                                    "move", "copy" -> {
                                        Text(st.label.ifBlank { "Folder tujuan belum dipilih" }, style = MaterialTheme.typography.bodyMedium, color = if (st.label.isBlank()) c.faint else c.ink)
                                        SdButton("Pilih folder tujuan", { pickFor = st }, kind = BtnKind.Secondary, icon = Lu.Folder)
                                        if (st.type == "copy") Row(verticalAlignment = Alignment.CenterVertically) { Column(Modifier.weight(1f)) { Text("Sinkronkan (cermin)", color = c.ink); Text("Salin hanya yang baru atau berubah.", style = MaterialTheme.typography.bodySmall, color = c.muted) }; SdSwitch(st.mirror, onChange = { st.mirror = it }) }
                                    }
                                    "tag" -> SdField(st.tag, { st.tag = it.take(40) }, "Nama tag")
                                    "notify" -> SdField(st.message, { st.message = it.take(300) }, "Pesan (opsional)")
                                    "webhook" -> { SdField(st.url, { st.url = it }, "Alamat webhook", keyboard = KeyboardType.Uri); SdField(st.secret, { st.secret = it }, "Rahasia penandatangan (opsional)", password = true) }
                                    "trash" -> Text("File dipindahkan ke Sampah dan bisa dipulihkan.", style = MaterialTheme.typography.bodySmall, color = c.muted)
                                }
                            }
                        }
                        if (steps.size < 5) SdButton("Tambah langkah", { steps.add(StepDraft("star")) }, kind = BtnKind.Secondary, icon = Lu.Plus)
                    }
                    if (item != null) SdButton("Hapus otomasi", { confirmDelete = true }, kind = BtnKind.Danger, icon = Lu.Trash)
                    androidx.compose.foundation.layout.Spacer(Modifier.size(24.dp))
                }
            }
        }
    }
    pickFor?.let { target ->
        FolderPickerDialog(api, storages, storages.firstOrNull { it.id == (if (target is StepDraft) target.storageId else storageId) }, if (target == "where") "Pantau" else "Pilih", { _, _ -> },
            onPickPath = { sid, fid, path -> if (target is StepDraft) { target.storageId = sid; target.folderId = fid; target.label = path } else { storageId = sid; folderId = fid; place = path } },
            onDismiss = { pickFor = null })
    }
    if (confirmDelete && item != null) ConfirmDialog("Hapus “${item.name}”?", "Riwayat jalannya ikut terhapus. File tidak disentuh.", "Hapus", {
        confirmDelete = false
        scope.launch { try { api.send("DELETE", "/automations/${item.id}"); say("Otomasi dihapus"); onDone(true) } catch (e: ApiException) { error = e.message } }
    }, { confirmDelete = false })
}
