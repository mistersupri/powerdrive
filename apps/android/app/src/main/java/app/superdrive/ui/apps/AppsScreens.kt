package app.superdrive.ui.apps

import android.annotation.SuppressLint
import android.webkit.JavascriptInterface
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import app.superdrive.core.Api
import app.superdrive.core.ApiException
import app.superdrive.core.AppInfo
import app.superdrive.core.AppsResponse
import app.superdrive.core.AvailablePlugin
import app.superdrive.core.CollaboraSession
import app.superdrive.core.FileEntry
import app.superdrive.core.FileOps
import app.superdrive.core.Me
import app.superdrive.core.SearchResult
import app.superdrive.core.Storage
import app.superdrive.ui.design.BarIcon
import app.superdrive.ui.design.BtnKind
import app.superdrive.ui.design.EmptyState
import app.superdrive.ui.design.Lu
import app.superdrive.ui.design.PageHeader
import app.superdrive.ui.design.SdButton
import app.superdrive.ui.design.SdCard
import app.superdrive.ui.design.SdField
import app.superdrive.ui.design.SdSwitch
import app.superdrive.ui.design.StatusPill
import app.superdrive.ui.design.pressable
import app.superdrive.ui.design.timeAgo
import app.superdrive.ui.files.ConfirmDialog
import app.superdrive.ui.files.DocumentEditor
import app.superdrive.ui.files.NewDocumentDialog
import app.superdrive.ui.theme.sd
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Request
import org.json.JSONObject
import java.net.URLEncoder

/** What opens an app: the app, and the file it was started from (a file action) if any. */
data class AppLaunch(val app: AppInfo, val file: FileEntry? = null)

/** The switched-on apps and a way to open one, offered to the file menus: plugins and Collabora add actions for matching files. */
class AppFiles(val apps: List<AppInfo>, val launch: (AppLaunch) -> Unit) {
    fun actionsFor(f: FileEntry): List<Pair<String, () -> Unit>> {
        if (f.isFolder) return emptyList()
        val ext = f.name.substringAfterLast('.', "").lowercase()
        return apps.filter { it.enabled }.flatMap { a -> a.fileActions.filter { it.ext.isEmpty() || ext in it.ext }.map { x -> x.label to { launch(AppLaunch(a, f)) } } }
    }
}
val LocalAppFiles = staticCompositionLocalOf<AppFiles?> { null }

private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")
private fun JsonObject.str(k: String) = this[k]?.jsonPrimitive?.contentOrNull

/** Full-screen host for one app. */
@Composable
fun AppHostScreen(launch: AppLaunch, api: Api, me: Me, say: (String) -> Unit, onClose: () -> Unit) {
    val c = MaterialTheme.sd; BackHandler(onBack = onClose)
    Scaffold(containerColor = c.canvas, contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0, 0, 0, 0),
        topBar = { PageHeader(launch.file?.name ?: launch.app.name, subtitle = if (launch.file != null) launch.app.name else null, leading = { BarIcon(Lu.Back, "Tutup", onClose, tint = c.ink) }) }) { pad ->
        Box(Modifier.padding(pad).fillMaxSize()) {
            when {
                launch.app.id == "notes" -> NotesPage(api, say)
                launch.app.id == "collabora" && launch.file != null -> CollaboraHost(launch.file, api)
                launch.app.kind == "plugin" -> PluginHost(launch.app, launch.file, api, me)
                else -> EmptyState(Lu.Info, "Aplikasi ini belum bisa dibuka di sini")
            }
        }
    }
}

/* ---------- the page that lists, switches on and installs apps ---------- */

@Composable
fun AppsPage(api: Api, isAdmin: Boolean, say: (String) -> Unit, onOpen: (AppInfo) -> Unit) {
    val c = MaterialTheme.sd; val scope = rememberCoroutineScope()
    var data by remember { mutableStateOf<AppsResponse?>(null) }; var available by remember { mutableStateOf<List<AvailablePlugin>>(emptyList()) }; var error by remember { mutableStateOf<String?>(null) }
    var confirmInstall by remember { mutableStateOf<AvailablePlugin?>(null) }; var removing by remember { mutableStateOf<AppInfo?>(null) }
    suspend fun load() {
        try { data = api.get<AppsResponse>("/apps"); error = null; if (isAdmin) available = api.get<List<AvailablePlugin>>("/apps/available") } catch (e: ApiException) { error = e.message }
    }
    LaunchedEffect(Unit) { load() }
    fun act(ok: String? = null, block: suspend () -> Unit) { scope.launch { try { block(); ok?.let(say) } catch (e: ApiException) { say(e.message ?: "Gagal.") }; load() } }
    val d = data
    when {
        d == null && error == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        d == null -> EmptyState(Lu.Info, "Tidak dapat memuat aplikasi", error)
        else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (d.apps.isEmpty()) item { EmptyState(Lu.Info, "Belum ada aplikasi aktif", "Admin dapat menyalakan aplikasi di sini.") }
            items(d.apps, key = { it.id }) { a ->
                SdCard(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(a.name, style = MaterialTheme.typography.titleSmall, color = c.ink)
                                StatusPill(if (a.kind == "plugin") "Plugin${a.version?.let { " v$it" } ?: ""}" else "Bawaan", c.surface2, c.muted, Modifier.padding(top = 4.dp))
                            }
                            if (isAdmin) SdSwitch(a.enabled, onChange = { on -> act { api.send("PATCH", "/apps/${enc(a.id)}/enabled", buildJsonObject { put("enabled", on) }) } })
                        }
                        if (a.description.isNotBlank()) Text(a.description, style = MaterialTheme.typography.bodySmall, color = c.muted)
                        if (a.kind == "plugin") Text(if (a.permissions.isEmpty()) "Tanpa izin khusus." else "Izin: " + a.permissions.joinToString("; ") { d.permissions[it] ?: it }, style = MaterialTheme.typography.labelMedium, color = c.faint)
                        if (a.id == "collabora" && isAdmin) CollaboraUrl(a, api, say) { scope.launch { load() } }
                        if (a.id == "collabora" && a.enabled) Text("Buka file Word, Excel, atau PowerPoint lewat menu ⋮ file → “Sunting di Collabora”.", style = MaterialTheme.typography.bodySmall, color = c.muted)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (a.enabled && (a.id == "notes" || (a.kind == "plugin" && a.nav))) SdButton("Buka", { onOpen(a) }, icon = Lu.Zap)
                            if (isAdmin && a.kind == "plugin") SdButton("Hapus", { removing = a }, kind = BtnKind.Danger, icon = Lu.Trash)
                        }
                    }
                }
            }
            if (isAdmin && available.isNotEmpty()) {
                item { Text("Plugin di folder server", style = MaterialTheme.typography.labelLarge, color = c.muted) }
                items(available, key = { it.manifest.id }) { p ->
                    SdCard(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text("${p.manifest.name} v${p.manifest.version}", style = MaterialTheme.typography.titleSmall, color = c.ink)
                            p.manifest.description?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = c.muted) }
                            SdButton("Pasang…", { confirmInstall = p }, kind = BtnKind.Secondary, icon = Lu.Plus)
                        }
                    }
                }
            }
            if (isAdmin) item { Text("Plugin berjalan di bingkai terisolasi dan hanya dapat meminta hal yang tercantum pada izinnya. Pemasangan dari manifes tempel tersedia di situs web.", style = MaterialTheme.typography.bodySmall, color = c.faint) }
        }
    }
    confirmInstall?.let { p ->
        val perms = data?.permissions ?: emptyMap()
        ConfirmDialog("Pasang “${p.manifest.name}”?", if (p.manifest.permissions.isEmpty()) "Plugin ini tidak meminta izin khusus." else "Plugin ini meminta izin:\n• " + p.manifest.permissions.joinToString("\n• ") { perms[it] ?: it }, "Pasang",
            { confirmInstall = null; act("Plugin dipasang") { api.send("POST", "/plugins", buildJsonObject { put("hostedId", p.manifest.id) }) } }, { confirmInstall = null })
    }
    removing?.let { a -> ConfirmDialog("Hapus “${a.name}”?", "File yang pernah dibuat atau diubah plugin ini tidak ikut terhapus.", "Hapus", { removing = null; act("Plugin dihapus") { api.send("DELETE", "/plugins/${enc(a.id.removePrefix("plugin:"))}") } }, { removing = null }) }
}

@Composable
private fun CollaboraUrl(a: AppInfo, api: Api, say: (String) -> Unit, onSaved: () -> Unit) {
    val scope = rememberCoroutineScope(); var url by remember(a.config) { mutableStateOf(a.config?.get("url") ?: "") }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SdField(url, { url = it }, "Alamat server Collabora Online", keyboard = androidx.compose.ui.text.input.KeyboardType.Uri, supporting = "Mis. https://office.contoh.id")
        SdButton("Simpan alamat", { scope.launch { try { api.send("PUT", "/apps/collabora/config", buildJsonObject { put("url", url.trim()) }); say("Alamat server disimpan"); onSaved() } catch (e: ApiException) { say(e.message ?: "Gagal.") } } }, kind = BtnKind.Secondary)
    }
}

/* ---------- Catatan ---------- */

@Composable
fun NotesPage(api: Api, say: (String) -> Unit) {
    val c = MaterialTheme.sd; val scope = rememberCoroutineScope(); val ops = remember { FileOps(api) }
    var term by remember { mutableStateOf("") }; var notes by remember { mutableStateOf<List<FileEntry>?>(null) }; var error by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<FileEntry?>(null) }; var creating by remember { mutableStateOf(false) }; var home by remember { mutableStateOf<Storage?>(null) }
    suspend fun load() { try { notes = api.get<SearchResult>("/search?ext=md,markdown,txt&sort=modified&limit=100" + if (term.isNotBlank()) "&q=${enc(term.trim())}" else "").items.filter { !it.isFolder }; error = null } catch (e: ApiException) { error = e.message } }
    LaunchedEffect(Unit) { home = try { api.get<List<Storage>>("/storages").let { l -> l.firstOrNull { it.isDefault && it.status == "CONNECTED" } ?: l.firstOrNull { it.status == "CONNECTED" } } } catch (_: ApiException) { null } }
    LaunchedEffect(term) { kotlinx.coroutines.delay(250); load() }
    editing?.let { f -> DocumentEditor(f, api, onClose = { editing = null; scope.launch { load() } }, say = say); return }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.weight(1f)) { SdField(term, { term = it }, "Cari catatan") }
            SdButton("Baru", { creating = true }, enabled = home != null, icon = Lu.Plus)
        }
        val list = notes
        when {
            list == null && error == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
            list == null -> EmptyState(Lu.Info, "Tidak dapat memuat catatan", error)
            list.isEmpty() -> EmptyState(Lu.File, if (term.isBlank()) "Belum ada catatan" else "Tidak ada catatan yang cocok", "Catatan adalah file Markdown (.md) dan teks (.txt) di penyimpanan Anda.")
            else -> LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(list, key = { "${it.storageId}:${it.id}" }) { n ->
                    SdCard(Modifier.fillMaxWidth(), onClick = { editing = n }) {
                        Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(n.name, style = MaterialTheme.typography.titleSmall, color = c.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(n.path ?: "/", style = MaterialTheme.typography.labelMedium, color = c.muted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Text(timeAgo(n.modifiedAt), style = MaterialTheme.typography.labelMedium, color = c.faint, modifier = Modifier.padding(start = 8.dp))
                        }
                    }
                }
            }
        }
    }
    if (creating) NewDocumentDialog(onCreate = { kind, name -> val h = home ?: return@NewDocumentDialog
        scope.launch { try { editing = ops.newDocument(h.id, "root", kind, name) } catch (e: ApiException) { say(e.message ?: "Gagal.") } } }, onDismiss = { creating = false })
}

/* ---------- Collabora Online ---------- */

/** Collabora's editor in a WebView. WOPI wants the token delivered by form POST, which is what postUrl does. */
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun CollaboraHost(file: FileEntry, api: Api) {
    var session by remember { mutableStateOf<CollaboraSession?>(null) }; var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(file.id) { try { session = api.post<CollaboraSession>("/collabora/session", buildJsonObject { put("storageId", file.storageId); put("fileId", file.id) }) } catch (e: ApiException) { error = e.message } }
    val s = session
    when {
        error != null -> EmptyState(Lu.Info, "Dokumen tidak dapat dibuka", error)
        s == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        else -> {
            val host = remember(s.src) { android.net.Uri.parse(s.src).host }
            AndroidView(modifier = Modifier.fillMaxSize(), factory = { ctx ->
                WebView(ctx).apply {
                    settings.javaScriptEnabled = true; settings.domStorageEnabled = true; settings.allowFileAccess = false; settings.allowContentAccess = false; settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    settings.setSupportMultipleWindows(false)
                    webViewClient = object : WebViewClient() {
                        // Links that leave Collabora's own server open in the browser, not inside the editor.
                        override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest): Boolean {
                            if (request.url.host == host) return false
                            try { ctx.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, request.url).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
                            return true
                        }
                    }
                    postUrl(s.src, "access_token=${enc(s.token)}&access_token_ttl=${s.expires}".toByteArray())
                }
            }, onRelease = { it.destroy() })
        }
    }
}

/* ---------- plugins ---------- */

private val NEEDS = mapOf("context" to null, "files.search" to "files.read", "files.list" to "files.read", "files.read" to "files.read", "storages.list" to "files.read", "files.create" to "files.write", "files.save" to "files.write")
private const val MAX_TEXT = 2 * 1024 * 1024

/** Carries out one plugin request as the signed-in person; the server still decides what they may touch. */
private suspend fun bridge(api: Api, app: AppInfo, me: Me, file: FileEntry?, method: String, p: JsonObject): JsonElement {
    val need = NEEDS[method] ?: if (method in NEEDS) null else throw ApiException(0, "UNKNOWN", "Metode tidak dikenal.")
    if (need != null && need !in app.permissions) throw ApiException(0, "DENIED", "Plugin ini tidak punya izin $need.")
    val ws = me.workspaces.firstOrNull { it.id == me.activeWorkspaceId }
    return when (method) {
        "context" -> buildJsonObject {
            put("workspace", buildJsonObject { put("id", me.activeWorkspaceId); put("name", ws?.name ?: "") })
            if ("user.read" in app.permissions) put("user", buildJsonObject { put("name", me.user.name) })
            file?.let { f -> put("file", buildJsonObject { put("id", f.id); put("storageId", f.storageId); put("name", f.name) }) }
            put("permissions", JsonArray(app.permissions.map { JsonPrimitive(it) }))
        }
        "storages.list" -> api.get<JsonElement>("/storages")
        "files.search" -> api.get<JsonElement>("/search?q=${enc((p.str("q") ?: "").take(200))}&ext=${enc((p.str("ext") ?: "").take(100))}&limit=${((p.str("limit")?.toIntOrNull()) ?: 50).coerceIn(1, 200)}" + (p.str("storageId")?.let { "&storageId=${enc(it)}" } ?: "") + (p.str("sort")?.let { "&sort=${enc(it)}" } ?: ""))
        "files.list" -> api.get<JsonElement>("/files?storageId=${enc(p.str("storageId") ?: "")}&folderId=${enc(p.str("folderId") ?: "root")}&limit=${((p.str("limit")?.toIntOrNull()) ?: 200).coerceIn(1, 1000)}")
        "files.read" -> {
            val stub = FileEntry(id = p.str("fileId") ?: "", storageId = p.str("storageId") ?: "", name = "", isFolder = false)
            withContext(Dispatchers.IO) {
                api.http.newCall(Request.Builder().url(api.download(stub)).build()).execute().use { r ->
                    if (!r.isSuccessful) throw ApiException(r.code, "FETCH", "File tidak dapat dibaca.")
                    val bytes = r.body!!.byteStream().readBytes(); if (bytes.size > MAX_TEXT) throw ApiException(0, "BIG", "File terlalu besar (maksimal 2 MB).")
                    JsonPrimitive(String(bytes, Charsets.UTF_8))
                }
            }
        }
        "files.create" -> api.post<JsonElement>("/files/new-document", buildJsonObject {
            put("storageId", p.str("storageId") ?: ""); put("parentId", p.str("parentId") ?: "root"); put("kind", if (p.str("kind") == "text") "text" else "markdown"); p.str("name")?.let { put("name", it) }; p.str("text")?.let { put("text", it) }
        })
        "files.save" -> api.put<JsonElement>("/files/${enc(p.str("storageId") ?: "")}/${enc(p.str("fileId") ?: "")}/text", buildJsonObject {
            put("text", p.str("text") ?: ""); p["expectVersion"]?.let { put("expectVersion", it) }
        })
        else -> JsonNull
    }
}

/**
 * Runs a plugin the way the website does: its page sits in a sandboxed frame inside a small page of ours, and the only thing it can do is send messages that we
 * check against the plugin's permissions and carry out as the signed-in person. (The page cannot read our cookies or storage from inside the sandbox.)
 */
@SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
@Composable
fun PluginHost(app: AppInfo, file: FileEntry?, api: Api, me: Me) {
    val scope = rememberCoroutineScope(); var web by remember { mutableStateOf<WebView?>(null) }
    val src = app.src?.let { if (it.startsWith("/")) api.server.trimEnd('/') + it else it }
    if (src == null) { EmptyState(Lu.Info, "Plugin tidak punya halaman"); return }
    val html = remember(src) {
        """<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,iframe{margin:0;height:100%;width:100%;border:0;background:#fff}</style></head><body>
<iframe id="f" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" src="${src.replace("&", "&amp;").replace("\"", "&quot;")}"></iframe>
<script>
const f=document.getElementById('f');
addEventListener('message',function(e){if(e.source!==f.contentWindow)return;var m=e.data;if(!m||m.sd!==1||typeof m.id!=='number'||typeof m.method!=='string')return;SdBridge.call(m.id,m.method,JSON.stringify(m.params||{}));});
window.__sdReply=function(id,ok,payload){f.contentWindow.postMessage(ok?{sd:1,id:id,result:JSON.parse(payload)}:{sd:1,id:id,error:payload},'*');};
</script></body></html>""".trimIndent()
    }
    DisposableEffect(Unit) { onDispose { web?.destroy() } }
    AndroidView(modifier = Modifier.fillMaxSize(), factory = { ctx ->
        WebView(ctx).apply {
            settings.javaScriptEnabled = true; settings.allowFileAccess = false; settings.allowContentAccess = false; settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW; settings.setSupportMultipleWindows(false)
            webViewClient = WebViewClient()
            val wv = this
            addJavascriptInterface(object {
                @JavascriptInterface fun call(id: Int, method: String, params: String) {
                    scope.launch {
                        fun reply(ok: Boolean, payload: String) { wv.post { wv.evaluateJavascript("window.__sdReply($id,$ok,${JSONObject.quote(payload)})", null) } }
                        try {
                            val p = try { kotlinx.serialization.json.Json.parseToJsonElement(params).jsonObject } catch (_: Exception) { JsonObject(emptyMap()) }
                            reply(true, bridge(api, app, me, file, method, p).toString())
                        } catch (e: ApiException) { reply(false, e.message ?: "Gagal.") } catch (e: Exception) { reply(false, "Gagal.") }
                    }
                }
            }, "SdBridge")
            loadDataWithBaseURL(api.server.trimEnd('/') + "/", html, "text/html", "utf-8", null)
            web = this
        }
    })
}
