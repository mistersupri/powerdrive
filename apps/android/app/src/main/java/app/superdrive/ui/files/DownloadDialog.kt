package app.superdrive.ui.files

import android.text.format.Formatter
import androidx.compose.foundation.border
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import app.superdrive.core.Api
import app.superdrive.core.ApiException
import app.superdrive.core.FileEntry
import app.superdrive.ui.theme.sd

private enum class Kind { Zip, Parts, Files }

/** "Unduh": shows how much will be downloaded, then asks for the format: one ZIP, a ZIP in parts, or file by file. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DownloadDialog(items: List<FileEntry>, label: String, api: Api, onStart: (DlPlan?, DlChoice) -> Unit, onDismiss: () -> Unit) {
    val c = MaterialTheme.sd; val context = LocalContext.current
    var plan by remember(items) { mutableStateOf<DlPlan?>(null) }
    var error by remember(items) { mutableStateOf<String?>(null) }
    var kind by remember { mutableStateOf(Kind.Zip) }
    var partBytes by remember { mutableLongStateOf(DL_PART_SIZES[1]) }
    LaunchedEffect(items) {
        try { plan = fetchDownloadPlan(api, items.first().storageId, items.map { it.id }) } catch (e: ApiException) { error = e.message ?: "Gagal menghitung ukuran." }
    }
    val p = plan
    val canFiles = p?.fileList?.isNotEmpty() == true
    val shown = if (kind == Kind.Files && !canFiles) Kind.Zip else kind
    fun size(n: Long) = Formatter.formatShortFileSize(context, n)
    AlertDialog(
        containerColor = c.surface, shape = RoundedCornerShape(22.dp), onDismissRequest = onDismiss,
        title = { Column { Text("Unduh"); Text("“$label”", style = MaterialTheme.typography.bodyMedium, color = c.muted, maxLines = 1) } },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    when {
                        error != null -> error!!
                        p == null -> "Menghitung ukuran…"
                        else -> "${p.files} file" + (if (p.folders > 0) " di ${p.folders} folder" else "") + " · " + size(p.bytes) +
                            (if (p.unknownSizes > 0) " + ${p.unknownSizes} file berukuran belum diketahui" else "") + (if (p.truncated) "\nIsinya sangat banyak: angka ini baru sebagian." else "")
                    },
                    style = MaterialTheme.typography.bodyMedium, color = if (error != null) c.dangerInk else c.ink,
                )
                OptionRow(shown == Kind.Zip, true, "Satu file ZIP", "Semua dalam satu berkas, susunan folder tetap. Tanpa kompresi, jadi cepat.") { kind = Kind.Zip }
                OptionRow(shown == Kind.Parts, true, "ZIP dipecah beberapa bagian", "Tiap bagian adalah ZIP yang bisa dibuka sendiri. Cocok untuk koneksi yang sering putus.") { kind = Kind.Parts }
                if (shown == Kind.Parts) {
                    FlowRow(Modifier.padding(start = 40.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        DL_PART_SIZES.forEach { s -> FilterChip(partBytes == s, { partBytes = s }, label = { Text(size(s)) }) }
                    }
                    p?.parts?.get(partBytes.toString())?.let { Text("→ $it bagian", Modifier.padding(start = 40.dp), style = MaterialTheme.typography.bodySmall, color = c.muted) }
                }
                OptionRow(shown == Kind.Files, canFiles, "Satu per satu, tanpa ZIP",
                    if (p == null || canFiles) "Setiap file diunduh sendiri; susunan folder tidak ikut." else "Hanya untuk paling banyak 100 file (di sini ${p.files}).") { kind = Kind.Files }
            }
        },
        confirmButton = {
            TextButton(enabled = p != null, onClick = {
                onStart(p, when (shown) { Kind.Zip -> DlChoice.Zip; Kind.Parts -> DlChoice.Parts(partBytes); Kind.Files -> DlChoice.Files }); onDismiss()
            }) { Text("Unduh") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Batal") } },
    )
}

@Composable
private fun OptionRow(on: Boolean, enabled: Boolean, title: String, hint: String, onSelect: () -> Unit) {
    val c = MaterialTheme.sd
    Row(
        Modifier.fillMaxWidth().border(1.dp, if (on) c.primary else c.line, RoundedCornerShape(12.dp))
            .selectable(selected = on, enabled = enabled, role = Role.RadioButton, onClick = onSelect).padding(horizontal = 4.dp, vertical = 6.dp),
        verticalAlignment = androidx.compose.ui.Alignment.Top,
    ) {
        RadioButton(on, onClick = null, enabled = enabled, modifier = Modifier.padding(start = 8.dp, top = 6.dp, end = 12.dp))
        Column(Modifier.padding(top = 6.dp, bottom = 6.dp, end = 8.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = if (enabled) c.ink else c.faint)
            Text(hint, style = MaterialTheme.typography.bodySmall, color = if (enabled) c.muted else c.faint)
        }
    }
}
