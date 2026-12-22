package app.superdrive.ui.files

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import app.superdrive.core.Api
import app.superdrive.core.ApiException
import android.net.Uri
import app.superdrive.core.FileEntry
import app.superdrive.core.FileOps
import app.superdrive.core.FolderPeek
import app.superdrive.core.FolderPeeks
import app.superdrive.core.ShareLink
import app.superdrive.core.UploadProgress
import app.superdrive.core.Uploader
import app.superdrive.core.FileListing
import app.superdrive.core.Storage
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

data class FilesState(
    val storages: List<Storage> = emptyList(),
    val storage: Storage? = null,
    /** Folder ids from the root down to where we are. Empty means the root. */
    val stack: List<String> = emptyList(),
    val items: List<FileEntry> = emptyList(),
    val folderName: String = "",
    val nextPage: String? = null,
    val loading: Boolean = true,
    val refreshing: Boolean = false,
    val loadingMore: Boolean = false,
    val error: String? = null,
    /** Ids picked in selection mode; empty means normal browsing. */
    val selection: Set<String> = emptySet(),
    /** One-line message shown as a snackbar, cleared once shown. */
    val notice: String? = null,
    val upload: UploadProgress? = null,
    val share: ShareLink? = null,
    /** An item to bring into view and highlight after "locate". */
    val focus: String? = null,
    /** A Google editor address to open in the browser or the Google app. */
    val openUrl: String? = null,
    /** The folder being browsed, as an item, so its own menu (rename, share, move, delete…) can be offered from the header. */
    val folder: FileEntry? = null,
    /** Folder id -> what is inside it, for the grid view. */
    val peeks: Map<String, FolderPeek> = emptyMap(),
    /** Results of searching this folder and everything below it; null while the search box is empty. */
    val hits: List<FileEntry>? = null,
    val searchingHere: Boolean = false,
)

/** Folders first, then by name the way a person reads it ("file 2" before "file 10"). */
fun sortedForDisplay(items: List<FileEntry>): List<FileEntry> =
    items.sortedWith(compareByDescending<FileEntry> { it.isFolder }.thenComparator { a, b -> naturalCompare(a.name, b.name) })

internal fun naturalCompare(a: String, b: String): Int {
    var i = 0; var j = 0
    while (i < a.length && j < b.length) {
        if (a[i].isDigit() && b[j].isDigit()) {
            var ie = i; while (ie < a.length && a[ie].isDigit()) ie++
            var je = j; while (je < b.length && b[je].isDigit()) je++
            val x = a.substring(i, ie).trimStart('0'); val y = b.substring(j, je).trimStart('0')
            val c = if (x.length != y.length) x.length.compareTo(y.length) else x.compareTo(y)
            if (c != 0) return c
            i = ie; j = je
        } else {
            val c = a[i].lowercaseChar().compareTo(b[j].lowercaseChar()); if (c != 0) return c
            i++; j++
        }
    }
    return (a.length - i).compareTo(b.length - j)
}

class FilesViewModel(private val api: Api, private val ops: FileOps = FileOps(api), private val uploader: Uploader? = null) : ViewModel() {
    private val _state = MutableStateFlow(FilesState())
    val state: StateFlow<FilesState> = _state
    private var job: Job? = null

    init { start() }

    private fun start() {
        viewModelScope.launch {
            try {
                val all = api.get<List<Storage>>("/storages").filter { it.status == "CONNECTED" }
                val first = all.firstOrNull { it.isDefault } ?: all.firstOrNull()
                _state.update { it.copy(storages = all, storage = first, error = if (first == null) "Belum ada penyimpanan yang terhubung." else null, loading = first != null) }
                pendingLocate?.let { (sid, folder, focus) -> pendingLocate = null; locate(sid, folder, focus); return@launch }
                val target = pendingStorage?.let { id -> all.firstOrNull { it.id == id } }; pendingStorage = null
                if (target != null) switchStorage(target) else if (first != null) load(refresh = false)
            } catch (e: ApiException) { _state.update { it.copy(loading = false, error = e.message) } }
        }
    }

    private fun folderId(s: FilesState) = s.stack.lastOrNull() ?: "root"

    /** One request for all folders on screen: how many items each holds and a few files to draw peeking out. */
    private fun loadPeeks(storageId: String, folders: List<FileEntry>) {
        if (folders.isEmpty()) return
        viewModelScope.launch {
            try {
                val r = api.post<FolderPeeks>("/files/folder-previews", buildJsonObject {
                    put("storageId", storageId)
                    put("ids", JsonArray(folders.take(200).map { JsonPrimitive(it.id) }))
                })
                _state.update { it.copy(peeks = it.peeks + r.items) }
            } catch (_: ApiException) { /* plain folder icons are fine */ }
        }
    }

    private var searchJob: Job? = null
    /** Searches the open folder AND every folder below it (the filter bar's own box only narrows what is loaded). Empty text clears the results. */
    fun searchHere(q: String, kind: KindFilter, sort: SortBy) {
        searchJob?.cancel()
        val s = _state.value; val st = s.storage ?: return
        if (q.isBlank()) { _state.update { it.copy(hits = null, searchingHere = false) }; return }
        _state.update { it.copy(searchingHere = true) }
        searchJob = viewModelScope.launch {
            kotlinx.coroutines.delay(350) // wait for a pause in typing
            try {
                val within = s.stack.lastOrNull()?.let { "&within=${java.net.URLEncoder.encode(it, "UTF-8")}" } ?: ""
                val type = when (kind) { KindFilter.All -> ""; KindFilter.Folders -> "&type=folder"; KindFilter.Images -> "&type=image"; KindFilter.Videos -> "&type=video"; KindFilter.Docs -> "&type=document,pdf"; KindFilter.Audio -> "&type=audio"; KindFilter.Archives -> "&type=archive" }
                val order = when (sort) { SortBy.Name -> "name"; SortBy.Newest -> "modified"; SortBy.Oldest -> "oldest"; SortBy.Largest -> "size" }
                val r = api.get<app.superdrive.core.SearchResult>("/search?q=${java.net.URLEncoder.encode(q.trim(), "UTF-8")}&storageId=${st.id}$within&limit=100&sort=$order$type")
                _state.update { it.copy(hits = r.items, searchingHere = false) }
            } catch (e: ApiException) { _state.update { it.copy(hits = emptyList(), searchingHere = false) } }
        }
    }

    /** Reads the open folder as an item (name, star, dates) for the header menu. */
    private fun loadFolderEntry(storageId: String, folderId: String) {
        viewModelScope.launch {
            try { val e = api.get<FileEntry>("/files/$storageId/$folderId"); _state.update { if (it.stack.lastOrNull() == folderId) it.copy(folder = e) else it } }
            catch (_: ApiException) { /* the menu simply stays short */ }
        }
    }

    private fun load(refresh: Boolean) {
        val s = _state.value; val storage = s.storage ?: return
        job?.cancel()
        _state.update { it.copy(loading = !refresh, refreshing = refresh, error = null) }
        job = viewModelScope.launch {
            try {
                val page = api.get<FileListing>("/files?storageId=${storage.id}&folderId=${java.net.URLEncoder.encode(folderId(s), "UTF-8")}&limit=200")
                _state.update { it.copy(items = sortedForDisplay(page.items), folderName = if (it.stack.isEmpty()) storageTitle(storage) else page.folder.name, nextPage = page.nextPageToken, loading = false, refreshing = false, folder = it.folder?.takeIf { f -> f.id == folderId(it) }) }
                if (s.stack.isNotEmpty()) loadFolderEntry(storage.id, folderId(s))
                loadPeeks(storage.id, page.items.filter { it.isFolder })
            } catch (e: ApiException) { _state.update { it.copy(loading = false, refreshing = false, error = e.message) } }
        }
    }

    fun loadMore() {
        val s = _state.value; val storage = s.storage ?: return; val token = s.nextPage ?: return
        if (s.loadingMore || s.loading) return
        _state.update { it.copy(loadingMore = true) }
        viewModelScope.launch {
            try {
                val page = api.get<FileListing>("/files?storageId=${storage.id}&folderId=${java.net.URLEncoder.encode(folderId(s), "UTF-8")}&limit=200&pageToken=${java.net.URLEncoder.encode(token, "UTF-8")}")
                _state.update { it.copy(items = sortedForDisplay(it.items + page.items), nextPage = page.nextPageToken, loadingMore = false) }
            } catch (e: ApiException) { _state.update { it.copy(loadingMore = false) } }
        }
    }

    fun open(folder: FileEntry) { _state.update { it.copy(stack = it.stack + folder.id, items = emptyList(), folderName = folder.name) }; load(refresh = false) }
    /** One folder up. False when already at the root (the caller then lets the app go back). */
    fun up(): Boolean { if (_state.value.stack.isEmpty()) return false; _state.update { it.copy(stack = it.stack.dropLast(1), items = emptyList()) }; load(refresh = false); return true }
    fun refresh() = load(refresh = true)
    fun retry() { if (_state.value.storage == null) start() else load(refresh = false) }
    fun switchStorage(s: Storage) { _state.update { it.copy(storage = s, stack = emptyList(), items = emptyList(), folderName = storageTitle(s)) }; load(refresh = false) }

    private fun storageTitle(s: Storage) = if (s.isDefault) "Semua file" else s.name

    /**
     * Opens a folder somewhere in a storage (from search, shares, transfers or upload history) and, when given, highlights one item in it.
     * folderId null means the top of the storage.
     */
    private var pendingLocate: Triple<String, String?, String?>? = null
    fun locate(storageId: String, folderId: String?, focusId: String? = null) {
        val st = _state.value.storages.firstOrNull { it.id == storageId }
        if (st == null) { pendingLocate = Triple(storageId, folderId, focusId); return }
        pendingLocate = null
        job?.cancel()
        _state.update { it.copy(storage = st, stack = emptyList(), items = emptyList(), folderName = storageTitle(st), loading = true, refreshing = false, error = null, selection = emptySet(), focus = null) }
        val target = folderId?.takeIf { it != "root" && it.isNotBlank() }
        job = viewModelScope.launch {
            try {
                val page = api.get<FileListing>("/files?storageId=${st.id}&folderId=${java.net.URLEncoder.encode(target ?: "root", "UTF-8")}&limit=200")
                _state.update { it.copy(stack = if (target == null) emptyList() else page.folder.path.map { c -> c.id }, items = sortedForDisplay(page.items), folderName = if (target == null) storageTitle(st) else page.folder.name, nextPage = page.nextPageToken, loading = false, focus = focusId, folder = null) }
                if (target != null) loadFolderEntry(st.id, page.folder.path.lastOrNull()?.id ?: target)
                loadPeeks(st.id, page.items.filter { it.isFolder })
            } catch (e: ApiException) { _state.update { it.copy(loading = false, error = e.message) } }
        }
    }
    fun clearFocus() = _state.update { it.copy(focus = null) }

    /** Opens a Word, Excel or PowerPoint file (or a Google file) from Google Drive in Google's own editor. */
    fun openInGoogle(f: FileEntry) {
        viewModelScope.launch {
            try { val i = ops.driveInfo(f); if (i.editUrl != null) _state.update { it.copy(openUrl = i.editUrl) } else say("File ini tidak bisa dibuka di editor Google.") }
            catch (e: ApiException) { say(e.message ?: "Gagal membuka di Google.") }
        }
    }
    fun urlOpened() = _state.update { it.copy(openUrl = null) }
    /** Makes a copy of a shared-with-me item in the person's own Drive. It runs as a transfer, so progress shows on the Transfer tab. */
    fun claim(f: FileEntry) = act("Disalin ke Drive Anda, folder “Dimiliki saya”. Progresnya ada di tab Transfer.") { ops.claim(f) }

    // ---- selection ----
    fun toggle(f: FileEntry) = _state.update { it.copy(selection = if (f.id in it.selection) it.selection - f.id else it.selection + f.id) }
    fun selectAll() = _state.update { it.copy(selection = it.items.map { f -> f.id }.toSet()) }
    fun clearSelection() = _state.update { it.copy(selection = emptySet()) }
    fun say(m: String) = _state.update { it.copy(notice = m) }
    fun noticeShown() = _state.update { it.copy(notice = null) }
    fun shareShown() = _state.update { it.copy(share = null) }
    private fun picked(): List<FileEntry> = _state.value.let { s -> s.items.filter { it.id in s.selection } }

    /** Runs one action, reports the outcome as a notice and reloads the listing. */
    private fun act(done: String, leave: Boolean = false, block: suspend () -> Unit) {
        viewModelScope.launch {
            try { block(); _state.update { it.copy(notice = done, selection = emptySet()) }; if (leave) up() else load(refresh = true) }
            catch (e: ApiException) { _state.update { it.copy(notice = e.message ?: "Gagal.") } }
        }
    }

    fun setColor(f: FileEntry, color: String) = act("Warna folder diubah") { ops.setColor(f, color) }
    fun rename(f: FileEntry, name: String) { if (name.isNotBlank() && name != f.name) act("Nama diubah") { ops.rename(f, name.trim()) } }
    /** Creates a Markdown or text document here and hands it back to be opened in the editor. */
    fun newDocument(kind: String, name: String, open: (FileEntry) -> Unit) {
        val s = _state.value; val st = s.storage ?: return
        viewModelScope.launch { try { val f = ops.newDocument(st.id, folderId(s), kind, name); load(refresh = true); open(f) } catch (e: ApiException) { _state.update { it.copy(notice = e.message) } } }
    }
    fun newFolders(text: String) {
        val s = _state.value; val st = s.storage ?: return
        if (text.isBlank()) return
        viewModelScope.launch {
            try {
                val (created, existing) = ops.newFolders(st.id, folderId(s), text)
                _state.update { it.copy(notice = "$created folder dibuat" + if (existing > 0) ", $existing sudah ada" else "") }; load(refresh = true)
            } catch (e: ApiException) { _state.update { it.copy(notice = e.message ?: "Gagal.") } }
        }
    }
    /** Copies next to the originals; the copies run as transfers, so reload a little later too. */
    fun duplicate(items: List<FileEntry>) {
        if (items.isEmpty()) return
        act(if (items.size == 1) "“${items.first().name}” diduplikat" else "${items.size} item diduplikat") { ops.duplicate(items) }
        viewModelScope.launch { kotlinx.coroutines.delay(2500); load(refresh = true) }
    }
    fun renameMany(items: List<FileEntry>, rule: app.superdrive.core.RenameRule) {
        viewModelScope.launch {
            try {
                val r = ops.renameMany(items, rule, dryRun = false); val skipped = r.items.count { it.status == "error" }
                _state.update { it.copy(notice = "${r.renamed} item diganti nama" + if (skipped > 0) ", $skipped dilewati" else "", selection = emptySet()) }; load(refresh = true)
            } catch (e: ApiException) { _state.update { it.copy(notice = e.message ?: "Gagal.") } }
        }
    }
    fun star(f: FileEntry) = act(if (f.starred) "Bintang dilepas" else "Diberi bintang") { ops.star(f, !f.starred) }
    /** True when one of these is the folder we are standing in: after it is gone, step out of it. */
    private fun includesHere(items: List<FileEntry>) = items.any { it.id == _state.value.stack.lastOrNull() }
    fun trash(items: List<FileEntry> = picked()) { if (items.isNotEmpty()) act(if (items.size == 1) "Dipindahkan ke sampah" else "${items.size} item dipindahkan ke sampah", leave = includesHere(items)) { items.forEach { ops.trash(it) } } }
    fun newFolder(name: String) {
        val s = _state.value; val st = s.storage ?: return
        if (name.isNotBlank()) act("Folder dibuat") { ops.newFolder(st.id, folderId(s), name.trim()) }
    }
    /** type is COPY or MOVE; the work runs on the server and shows on the Transfer tab. */
    fun transfer(type: String, items: List<FileEntry>, destStorageId: String, destFolderId: String) {
        if (items.isNotEmpty()) act(if (type == "MOVE") "Pemindahan dimulai" else "Penyalinan dimulai", leave = type == "MOVE" && includesHere(items)) { ops.transfer(type, items, destStorageId, destFolderId) }
    }
    fun createShare(items: List<FileEntry>, role: String, days: Int?, password: String?, title: String?) {
        viewModelScope.launch {
            try { val link = ops.createShare(items, role, days, password, title); _state.update { it.copy(share = link, selection = emptySet()) } }
            catch (e: ApiException) { _state.update { it.copy(notice = e.message ?: "Gagal membuat tautan.") } }
        }
    }

    fun upload(uris: List<Uri>) {
        val s = _state.value; val st = s.storage ?: return; val up = uploader ?: return
        if (uris.isEmpty() || s.upload != null) return
        viewModelScope.launch {
            try {
                val n = up.upload(st.id, folderId(s), uris) { p -> _state.update { it.copy(upload = p) } }
                _state.update { it.copy(upload = null, notice = if (n == 1) "1 file terunggah" else "$n file terunggah") }
                load(refresh = true)
            } catch (e: ApiException) { _state.update { it.copy(upload = null, notice = e.message ?: "Unggahan gagal.") } }
        }
    }

    fun uploadFolder(tree: Uri) {
        val s = _state.value; val st = s.storage ?: return; val up = uploader ?: return
        if (s.upload != null) return
        viewModelScope.launch {
            try {
                val n = up.uploadFolder(st.id, folderId(s), tree) { p -> _state.update { it.copy(upload = p) } }
                _state.update { it.copy(upload = null, notice = if (n == 1) "Folder terunggah (1 file)" else "Folder terunggah ($n file)") }
                load(refresh = true)
            } catch (e: ApiException) { _state.update { it.copy(upload = null, notice = e.message ?: "Unggahan gagal.") }; load(refresh = true) }
        }
    }

    /** Jumps to one storage (from the Beranda cards). Waits for the storage list when it is still loading. */
    private var pendingStorage: String? = null
    fun openStorage(id: String) {
        val st = _state.value.storages.firstOrNull { it.id == id }
        if (st == null) { pendingStorage = id; return }
        pendingStorage = null; switchStorage(st)
    }

    // ---- details ----
    fun ops(): FileOps = ops
    fun currentFolder(): Pair<String, String>? = _state.value.let { s -> s.storage?.let { it.id to folderId(s) } }
}
