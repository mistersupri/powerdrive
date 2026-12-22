package app.superdrive.core

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.graphics.Color

/**
 * A small Markdown reader for the editor's preview. It yields blocks of styled text (never HTML, so nothing in a document can run), covering headings, paragraphs,
 * bullet / numbered / task lists, quotes, fenced code, tables (as aligned text) and rules; inline bold, italic, strike, code and links (shown, not followed).
 */
sealed interface MdBlock {
    data class Heading(val level: Int, val text: AnnotatedString) : MdBlock
    data class Para(val text: AnnotatedString) : MdBlock
    data class Item(val depth: Int, val marker: String, val checked: Boolean?, val text: AnnotatedString) : MdBlock
    data class Quote(val text: AnnotatedString) : MdBlock
    data class Code(val text: String) : MdBlock
    data class Table(val rows: List<List<AnnotatedString>>) : MdBlock
    data object Rule : MdBlock
}

fun mdInline(src: String, link: Color, codeBg: Color): AnnotatedString = buildAnnotatedString {
    var i = 0
    fun closing(from: Int, mark: String): Int { var j = from; while (j < src.length) { if (src[j] == '\\') { j += 2; continue }; if (src.startsWith(mark, j)) return j; j++ }; return -1 }
    while (i < src.length) {
        val ch = src[i]
        if (ch == '\\' && i + 1 < src.length && src[i + 1] in "\\`*_{}[]()#+-.!|~>") { append(src[i + 1]); i += 2; continue }
        if (ch == '`') { val e = src.indexOf('`', i + 1); if (e > i) { pushStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBg)); append(src.substring(i + 1, e)); pop(); i = e + 1; continue } }
        if (ch == '!' && src.startsWith("![", i)) { val m = Regex("^!\\[([^\\]]*)\\]\\(([^)]*)\\)").find(src.substring(i)); if (m != null) { append(m.groupValues[1].ifBlank { "gambar" }); i += m.value.length; continue } }
        if (ch == '[') {
            val close = closing(i + 1, "]"); val m = if (close > 0) Regex("^\\(([^)\\s]*)(?:\\s+\"[^\"]*\")?\\)").find(src.substring(close + 1)) else null
            if (m != null) { pushStyle(SpanStyle(color = link, textDecoration = TextDecoration.Underline)); append(mdInline(src.substring(i + 1, close), link, codeBg)); pop(); i = close + 1 + m.value.length; continue }
        }
        var done = false
        for ((mark, style) in listOf("**" to SpanStyle(fontWeight = FontWeight.Bold), "__" to SpanStyle(fontWeight = FontWeight.Bold), "~~" to SpanStyle(textDecoration = TextDecoration.LineThrough), "*" to SpanStyle(fontStyle = FontStyle.Italic), "_" to SpanStyle(fontStyle = FontStyle.Italic))) {
            if (!src.startsWith(mark, i)) continue
            if (mark.startsWith("_") && i > 0 && src[i - 1].isLetterOrDigit()) continue
            if (i + mark.length >= src.length || src[i + mark.length].isWhitespace()) continue
            val e = closing(i + mark.length, mark)
            if (e > i + mark.length && !src[e - 1].isWhitespace()) { pushStyle(style); append(mdInline(src.substring(i + mark.length, e), link, codeBg)); pop(); i = e + mark.length; done = true; break }
        }
        if (done) continue
        append(ch); i++
    }
}

fun parseMd(src: String, link: Color, codeBg: Color): List<MdBlock> {
    val lines = src.replace("\r\n", "\n").replace('\r', '\n').split('\n'); val out = ArrayList<MdBlock>(); var i = 0
    fun inl(s: String) = mdInline(s, link, codeBg)
    fun cells(l: String) = l.trim().removePrefix("|").removeSuffix("|").split('|').map { it.trim() }
    while (i < lines.size) {
        val l = lines[i]
        if (l.isBlank()) { i++; continue }
        if (l.trimStart().startsWith("```") || l.trimStart().startsWith("~~~")) {
            val fence = l.trimStart().take(3); val body = ArrayList<String>(); i++
            while (i < lines.size && !lines[i].trimStart().startsWith(fence)) body.add(lines[i++]); i++
            out.add(MdBlock.Code(body.joinToString("\n"))); continue
        }
        val h = Regex("^ {0,3}(#{1,6})\\s+(.*?)\\s*#*\\s*$").find(l)
        if (h != null) { out.add(MdBlock.Heading(h.groupValues[1].length, inl(h.groupValues[2]))); i++; continue }
        if (Regex("^ {0,3}([-*_])( *\\1){2,} *$").matches(l)) { out.add(MdBlock.Rule); i++; continue }
        if (l.trimStart().startsWith(">")) { val q = ArrayList<String>(); while (i < lines.size && lines[i].trimStart().startsWith(">")) q.add(lines[i++].trimStart().removePrefix(">").trim()); out.add(MdBlock.Quote(inl(q.joinToString(" ")))); continue }
        val li = Regex("^(\\s*)([-*+]|\\d{1,9}[.)])\\s+(.*)$").find(l)
        if (li != null) {
            val depth = li.groupValues[1].length / 2; val mk = li.groupValues[2]; var body = li.groupValues[3]; var checked: Boolean? = null
            Regex("^\\[([ xX])\\]\\s+(.*)$").find(body)?.let { t -> checked = t.groupValues[1] != " "; body = t.groupValues[2] }
            out.add(MdBlock.Item(depth, if (mk[0].isDigit()) mk else "•", checked, inl(body))); i++; continue
        }
        if (l.contains('|') && i + 1 < lines.size && Regex("^\\s*\\|?\\s*:?-+:?\\s*(\\|\\s*:?-+:?\\s*)*\\|?\\s*$").matches(lines[i + 1])) {
            val rows = ArrayList<List<AnnotatedString>>(); rows.add(cells(l).map { inl(it) }); i += 2
            while (i < lines.size && lines[i].isNotBlank() && lines[i].contains('|')) rows.add(cells(lines[i++]).map { inl(it) })
            out.add(MdBlock.Table(rows)); continue
        }
        val para = ArrayList<String>(); para.add(l.trim()); i++
        while (i < lines.size && lines[i].isNotBlank() && !Regex("^\\s*(#{1,6}\\s|>|```|~~~|[-*+]\\s|\\d{1,9}[.)]\\s)").containsMatchIn(lines[i])) para.add(lines[i++].trim())
        out.add(MdBlock.Para(inl(para.joinToString(" "))))
    }
    return out
}
