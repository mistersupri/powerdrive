package app.superdrive.ui.files

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.superdrive.core.Api
import app.superdrive.core.ApiException
import app.superdrive.core.FileEntry
import app.superdrive.core.FileOps
import app.superdrive.core.MdBlock
import app.superdrive.core.parseMd
import app.superdrive.ui.design.BarIcon
import app.superdrive.ui.design.BtnKind
import app.superdrive.ui.design.Lu
import app.superdrive.ui.design.PageHeader
import app.superdrive.ui.design.SdButton
import app.superdrive.ui.design.SlidingTabs
import app.superdrive.ui.design.pressable
import app.superdrive.ui.theme.sd
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Request

/** Files the editor opens: text and Markdown that are small enough to hold in memory (the server's limit is 2 MB). */
fun isEditableText(f: FileEntry): Boolean {
    if (f.isFolder || (f.size ?: 0) > 2L * 1024 * 1024) return false
    val ext = f.name.substringAfterLast('.', "").lowercase()
    return f.name.contains('.') && ext in setOf("md", "markdown", "txt", "text", "log", "csv", "tsv", "json", "yml", "yaml", "xml", "ini", "conf", "cfg", "toml", "env", "html", "htm", "css", "js", "mjs", "ts", "tsx", "jsx", "py", "sh", "sql", "tex", "rst")
}

/** The preview of a Markdown document, drawn from parsed blocks. */
@Composable
fun MarkdownPreview(text: String, modifier: Modifier = Modifier) {
    val c = MaterialTheme.sd
    val blocks = remember(text, c.primaryInk, c.surface2) { parseMd(text, c.primaryInk, c.surface2) }
    Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (blocks.isEmpty()) Text("Belum ada isi.", color = c.muted)
        blocks.forEach { b ->
            when (b) {
                is MdBlock.Heading -> Text(b.text, color = c.ink, fontWeight = FontWeight.Bold, fontSize = when (b.level) { 1 -> 26.sp; 2 -> 21.sp; 3 -> 18.sp; else -> 16.sp }, modifier = Modifier.padding(top = if (b.level <= 2) 8.dp else 4.dp))
                is MdBlock.Para -> Text(b.text, color = c.ink, style = MaterialTheme.typography.bodyLarge)
                is MdBlock.Item -> Row(Modifier.padding(start = (b.depth * 18).dp)) {
                    Text(when (b.checked) { true -> "☑"; false -> "☐"; null -> b.marker }, Modifier.padding(end = 8.dp), color = c.muted)
                    Text(b.text, color = if (b.checked == true) c.muted else c.ink, textDecoration = if (b.checked == true) TextDecoration.LineThrough else null, style = MaterialTheme.typography.bodyLarge)
                }
                is MdBlock.Quote -> Text(b.text, Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(c.surface2).padding(12.dp), color = c.muted, style = MaterialTheme.typography.bodyLarge)
                is MdBlock.Code -> Text(b.text, Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(c.surface2).horizontalScroll(rememberScrollState()).padding(12.dp), color = c.ink, fontFamily = FontFamily.Monospace, fontSize = 13.sp)
                is MdBlock.Table -> Column(Modifier.horizontalScroll(rememberScrollState()).clip(RoundedCornerShape(10.dp)).background(c.surface2).padding(8.dp)) {
                    b.rows.forEachIndexed { r, row -> Row { row.forEach { cell -> Text(cell, Modifier.padding(horizontal = 8.dp, vertical = 4.dp).size(width = 110.dp, height = 28.dp), color = c.ink, fontWeight = if (r == 0) FontWeight.SemiBold else null, maxLines = 1, style = MaterialTheme.typography.bodyMedium) } } }
                }
                MdBlock.Rule -> Box(Modifier.fillMaxWidth().padding(vertical = 6.dp).size(1.dp).background(c.line))
            }
        }
    }
}

/**
 * Writes a text or Markdown file in place. Saving replaces the text (the earlier one goes to the server's trash), and a file that changed elsewhere since it was opened
 * is not overwritten: the person chooses to reload or to overwrite. Markdown gets formatting buttons and a preview tab.
 */
@Composable
fun DocumentEditor(file: FileEntry, api: Api, onClose: (saved: FileEntry?) -> Unit, say: (String) -> Unit) {
    val c = MaterialTheme.sd; val scope = rememberCoroutineScope(); val ops = remember { FileOps(api) }
    var cur by remember { mutableStateOf(file) }; var value by remember { mutableStateOf(TextFieldValue("")) }; var saved by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(true) }; var busy by remember { mutableStateOf(false) }; var error by remember { mutableStateOf<String?>(null) }; var stale by remember { mutableStateOf(false) }
    var tab by remember { mutableStateOf(0) }; var leave by remember { mutableStateOf(false) }; var changed by remember { mutableStateOf<FileEntry?>(null) }
    val md = file.name.lowercase().let { it.endsWith(".md") || it.endsWith(".markdown") }
    val dirty = value.text != saved

    suspend fun load(f: FileEntry) {
        loading = true; error = null
        try {
            val t = withContext(Dispatchers.IO) { api.http.newCall(Request.Builder().url(api.download(f)).build()).execute().use { r -> if (!r.isSuccessful) throw ApiException(r.code, "FETCH", "Gagal memuat dokumen (HTTP ${r.code})."); r.body!!.string() } }
            value = TextFieldValue(t); saved = t
        } catch (e: ApiException) { error = e.message } catch (e: java.io.IOException) { error = "Gagal memuat dokumen. Periksa koneksi Anda." }
        loading = false
    }
    LaunchedEffect(file.id) { load(file) }
    fun save(force: Boolean, then: (() -> Unit)? = null) {
        if (busy || loading) return
        scope.launch {
            busy = true; error = null; stale = false
            try { val r = ops.saveText(cur, value.text, if (force) null else cur.version); cur = r; changed = r; saved = value.text; say("Tersimpan"); then?.invoke() }
            catch (e: ApiException) { if (e.code == "STALE_VERSION") stale = true; error = e.message }
            finally { busy = false }
        }
    }
    fun reload() { scope.launch { stale = false; try { cur = ops.listOne(cur) ?: cur } catch (_: ApiException) {}; load(cur) } }
    fun close() { if (dirty && !leave) leave = true else onClose(changed) }
    BackHandler(onBack = ::close)

    // Formatting: wrap the selection, or prefix its lines.
    fun wrap(l: String, r: String, ph: String) {
        val s = value.selection; val sel = value.text.substring(s.min, s.max).ifEmpty { ph }
        value = TextFieldValue(value.text.replaceRange(s.min, s.max, l + sel + r), TextRange(s.min + l.length, s.min + l.length + sel.length))
    }
    fun lines(prefix: String) {
        val s = value.selection; val sel = value.text.substring(s.min, s.max).ifEmpty { "item" }; val out = sel.split("\n").joinToString("\n") { prefix + it }
        value = TextFieldValue(value.text.replaceRange(s.min, s.max, out), TextRange(s.min + out.length))
    }

    Column(Modifier.fillMaxSize().background(c.canvas).imePadding()) {
        PageHeader(cur.name, subtitle = if (dirty) "Belum disimpan" else "Tersimpan", leading = { BarIcon(Lu.Back, "Tutup", ::close, tint = MaterialTheme.colorScheme.onSurface) }) {
            SdButton("Simpan", { save(false) }, enabled = dirty && !loading, busy = busy)
        }
        error?.let { e ->
            Column(Modifier.fillMaxWidth().padding(12.dp).clip(RoundedCornerShape(12.dp)).background(c.dangerSoft).padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(e, color = c.dangerInk, style = MaterialTheme.typography.bodySmall)
                if (stale) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { SdButton("Muat ulang", { reload() }, kind = BtnKind.Secondary); SdButton("Timpa", { save(true) }, kind = BtnKind.Danger) }
            }
        }
        if (md) SlidingTabs(listOf("Tulis", "Pratinjau"), tab, { tab = it }, Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
        if (md && tab == 0) Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            listOf<Triple<String, androidx.compose.ui.graphics.vector.ImageVector, () -> Unit>>(
                Triple("Tebal", Lu.Bold) { wrap("**", "**", "teks tebal") }, Triple("Miring", Lu.Italic) { wrap("*", "*", "teks miring") }, Triple("Judul", Lu.Heading) { lines("## ") },
                Triple("Daftar", Lu.List) { lines("- ") }, Triple("Daftar centang", Lu.Check) { lines("- [ ] ") }, Triple("Kode", Lu.Code) { wrap("`", "`", "kode") }, Triple("Tautan", Lu.Link) { wrap("[", "](https://)", "teks") },
            ).forEach { (label, icon, act) -> Box(Modifier.size(44.dp).clip(RoundedCornerShape(12.dp)).pressable(onClick = act, shape = RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) { Icon(icon, label, tint = c.muted, modifier = Modifier.size(20.dp)) } }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when {
                loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                md && tab == 1 -> MarkdownPreview(value.text, Modifier.fillMaxSize())
                else -> BasicTextField(value, { value = it }, Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
                    textStyle = MaterialTheme.typography.bodyMedium.copy(color = c.ink, fontFamily = FontFamily.Monospace, fontSize = 15.sp, lineHeight = 23.sp), cursorBrush = SolidColor(c.primary),
                    decorationBox = { inner -> if (value.text.isEmpty()) Text("Mulai menulis…", color = c.faint, fontFamily = FontFamily.Monospace, fontSize = 15.sp); inner() })
            }
        }
    }
    if (leave) androidx.compose.material3.AlertDialog(
        containerColor = c.surface, shape = RoundedCornerShape(22.dp), onDismissRequest = { leave = false }, title = { Text("Simpan perubahan?") }, text = { Text("Ada perubahan yang belum disimpan.") },
        confirmButton = { androidx.compose.material3.TextButton(onClick = { leave = false; save(false) { onClose(changed) } }) { Text("Simpan & tutup") } },
        dismissButton = { Row { androidx.compose.material3.TextButton(onClick = { leave = false }) { Text("Lanjut menyunting") }; androidx.compose.material3.TextButton(onClick = { leave = false; onClose(changed) }) { Text("Buang", color = c.dangerInk) } } },
    )
}

/** Name and type of a new document. */
@Composable
fun NewDocumentDialog(onCreate: (kind: String, name: String) -> Unit, onDismiss: () -> Unit) {
    val c = MaterialTheme.sd; var kind by remember { mutableStateOf("markdown") }; var name by remember { mutableStateOf("") }
    androidx.compose.material3.AlertDialog(
        containerColor = c.surface, shape = RoundedCornerShape(22.dp), onDismissRequest = onDismiss, title = { Text("Dokumen baru") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                SlidingTabs(listOf("Markdown (.md)", "Teks (.txt)"), if (kind == "markdown") 0 else 1, { kind = if (it == 0) "markdown" else "text" })
                app.superdrive.ui.design.SdField(name, { name = it }, "Nama", supporting = "Kosongkan untuk “${if (kind == "markdown") "Dokumen baru.md" else "Catatan baru.txt"}”")
            }
        },
        confirmButton = { androidx.compose.material3.TextButton(onClick = { onCreate(kind, name); onDismiss() }) { Text("Buat dan sunting") } },
        dismissButton = { androidx.compose.material3.TextButton(onClick = onDismiss) { Text("Batal") } },
    )
}
