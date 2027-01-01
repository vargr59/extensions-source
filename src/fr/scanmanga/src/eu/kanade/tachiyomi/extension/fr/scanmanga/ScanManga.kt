package eu.kanade.tachiyomi.extension.fr.scanmanga

import android.util.Base64
import eu.kanade.tachiyomi.source.model.FilterList
import keiyoushi.annotation.Source
import keiyoushi.network.Fetch
import keiyoushi.network.get
import keiyoushi.network.setDesktopUserAgent
import keiyoushi.source.KeiSource
import keiyoushi.source.model.MangasPage
import keiyoushi.source.model.Page
import keiyoushi.source.model.SChapter
import keiyoushi.source.model.SManga
import keiyoushi.source.model.SMangaUpdate
import keiyoushi.source.model.getUrlWithoutDomain
import keiyoushi.utils.asJsoup
import keiyoushi.utils.inflate
import keiyoushi.utils.ownTextOrNull
import keiyoushi.utils.parseAs
import keiyoushi.utils.runWebView
import keiyoushi.utils.textOrNull
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.Headers
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Request
import org.jsoup.nodes.Document
import java.io.IOException
import kotlin.time.Duration.Companion.seconds

@Source
abstract class ScanManga : KeiSource() {
    private val domain get() = baseUrl.toHttpUrl().topPrivateDomain()!!
    private val baseImageUrl get() = "https://static.$domain/img/manga"
    private val baseSearchUrl get() = "https://bqj.$domain/search/quick.json"

    private val stripEmptyXRequestedWith = Interceptor { chain ->
        val request = chain.request()
        chain.proceed(if (request.header("X-Requested-With") == "") request.newBuilder().removeHeader("X-Requested-With").build() else request)
    }

    // A refused page image redirects to a valid placeholder PNG, which would otherwise be shown and downloaded as the page
    private val rejectPlaceholder = Interceptor { chain ->
        chain.proceed(chain.request()).also {
            if ("/lelsec" in it.request.url.encodedPath) it.use { throw IOException("Le site a refusé l'image de cette page.") }
        }
    }

    override fun OkHttpClient.Builder.configureClient(): OkHttpClient.Builder = addNetworkInterceptor(stripEmptyXRequestedWith)
        .addInterceptor(rejectPlaceholder)

    private val desktopHeaders get() = headers.newBuilder().setDesktopUserAgent().build()

    override fun Headers.Builder.configureHeaders(): Headers.Builder = add("accept-language", "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7")
        .set("X-Requested-With", "")

    // Popular
    override suspend fun getPopularMangaList(page: Int): MangasPage {
        // The mobile TOP page only has 130x45 banners; the desktop one has the actual covers but redirects mobile user agents
        val mangas = client.get("https://www.$domain/TOP-Manga-Webtoon-47.html", desktopHeaders, Fetch.DOCUMENT).asJsoup().select("#liste_series div.image_manga a:has(img)").map { element ->
            val img = element.selectFirst("img")!!

            SManga(
                url = getUrlWithoutDomain(element.absUrl("href")),
                title = img.attr("title"),
                thumbnailUrl = img.attr("data-original"),
            )
        }

        return MangasPage(mangas, false)
    }

    // Latest
    override suspend fun getLatestMangaList(page: Int): MangasPage {
        // Desktop user agents (Suwayomi) get redirected away from the mobile page. The banners are replaced by the cover with the details.
        val mangas = client.get("https://www.$domain/", desktopHeaders, Fetch.DOCUMENT).asJsoup().select("#content_news article").mapNotNull { element ->
            val mangaElement = element.selectFirst("a.nom_manga") ?: return@mapNotNull null

            SManga(
                url = getUrlWithoutDomain(mangaElement.absUrl("href")),
                title = mangaElement.text(),
                thumbnailUrl = element.selectFirst(".logo_manga img")?.absUrl("src"),
            )
        }.distinctBy { it.url } // one entry per new chapter

        return MangasPage(mangas, false)
    }

    // Search
    override suspend fun getMangaByUrl(url: HttpUrl): SManga? {
        if (url.topPrivateDomain() != domain || !MANGA_PATH_REGEX.matches(url.encodedPath)) return null

        return mangaDetailsParse(getMangaDocument(url.encodedPath), url.encodedPath).apply { initialized = true }
    }

    override suspend fun getSearchMangaList(page: Int, query: String, filters: FilterList): MangasPage {
        val url = baseSearchUrl.toHttpUrl().newBuilder()
            .addQueryParameter("term", query)
            .build()

        val searchHeaders = headers.newBuilder()
            .set("Content-type", "application/json; charset=UTF-8")
            .build()

        // No results come back as `[]` instead of an object
        val mangas = client.get(url, searchHeaders, Fetch.XHR).parseAs<MangaSearchDto> { if (it == "[]") """{"title":null}""" else it }
            .title?.map {
                SManga(
                    url = getUrlWithoutDomain(it.url),
                    title = it.nomMatch,
                    thumbnailUrl = "$baseImageUrl/${it.image}",
                )
            }.orEmpty()

        return MangasPage(mangas, false)
    }

    // Details + chapters (same page)
    override suspend fun getMangaUpdate(
        manga: SManga,
        chapters: List<SChapter>,
        fetchDetails: Boolean,
        fetchChapters: Boolean,
    ): SMangaUpdate {
        val document = getMangaDocument(manga.url)
        return SMangaUpdate(mangaDetailsParse(document, manga.url), chapterListParse(document))
    }

    // The mobile page leaves out the chapters of some titles, and desktop user agents (Suwayomi) get redirected away from it
    private suspend fun getMangaDocument(path: String): Document = client.get("https://www.$domain$path", desktopHeaders, Fetch.DOCUMENT).asJsoup()

    private fun mangaDetailsParse(document: Document, url: String): SManga {
        // Labels and values are two separate lists
        val labels = document.select("div.contenu_titres_fiche_technique > ul > li").map { it.text() }
        val values = document.select("div.contenu_texte_fiche_technique > ul > li")
        fun value(label: String) = values.getOrNull(labels.indexOf(label))
        val statusText = value("Statut")?.text()?.lowercase().orEmpty()

        return SManga(
            url = url,
            title = document.selectFirst("h2[itemprop~=name]")!!.text(),
            author = value("Auteur/Artiste")?.select("a")?.joinToString { it.text() }?.ifEmpty { null },
            // A child holds an invisible character
            description = document.selectFirst("p[itemprop=description]")?.ownTextOrNull(),
            // The links also hold a span with an explanation of the genre
            genres = listOfNotNull(value("Catégorie")?.textOrNull()) + value("Genres")?.select("a")?.mapNotNull { it.ownTextOrNull() }.orEmpty(),
            status = when {
                // Chapters are listed, but only external publishers host them
                document.selectFirst("li.chapitre") != null && document.selectFirst(CHAPTER_SELECTOR) == null -> SManga.Status.LICENSED
                "en cours" in statusText -> SManga.Status.ONGOING
                "en pause" in statusText -> SManga.Status.ON_HIATUS
                "terminé" in statusText -> SManga.Status.COMPLETED
                else -> SManga.Status.UNKNOWN
            },
            thumbnailUrl = document.selectFirst("meta[itemprop=image]")?.absUrl("content"),
        )
    }

    // Licensed series also list chapters hosted by external publishers (izneo, mangaplus, ono.live).
    private fun chapterListParse(document: Document): List<SChapter> = document.select(CHAPTER_SELECTOR).map { element ->
        SChapter(
            url = getUrlWithoutDomain(element.absUrl("href")),
            name = listOfNotNull(element.text(), element.parent()!!.ownTextOrNull()?.removePrefix(":")?.trim()?.ifEmpty { null }).joinToString(" - "),
        )
    }

    // Pages
    private fun dataAPI(data: String, idc: Int): UrlPayload {
        if (data.contains("error")) {
            error("Received error response from data API: $data")
        }

        val inflated = String(Base64.decode(data, Base64.DEFAULT).inflate())

        // Remove trailing hex string and reverse
        val reversed = inflated.removeSuffix(idc.toString(16)).reversed()

        return String(Base64.decode(reversed, Base64.DEFAULT)).parseAs<UrlPayload>()
    }

    override suspend fun getPageList(chapter: SChapter): List<Page> {
        val chapterUrl = getChapterUrl(chapter)
        val chapterId = chapterUrl.substringAfterLast('_').substringBefore('.').toInt()
        val data = captureLelData(chapterUrl, chapterId)

        return dataAPI(data, chapterId)
            .imageUrls()
            .mapIndexed { index, imageUrl -> Page(index, url = chapterUrl, imageUrl = imageUrl) }
    }

    // The image host answers with a placeholder unless the Referer is the chapter page in full, as the reader sends it.
    // Page lists cached before this have no url.
    override fun getImageRequest(page: Page): Request = super.getImageRequest(page).run {
        if (page.url.isEmpty()) this else newBuilder().header("Referer", page.url).build()
    }

    // The reader downloads pages with fetch(); the image host blocks requests sent as images
    override val imageFetch get() = Fetch.XHR

    private val siteOrigins get() = setOf("https://*.$domain")

    private val webViewMutex = Mutex()

    /**
     * The site's reader runs in a hidden WebView. Instead of capturing the lel API request and replaying it with OkHttp
     * (which gets HTTP 500), the browser's own fetch goes through and the response is captured.
     * The user gets to see the WebView when a Cloudflare challenge shows up.
     */
    private suspend fun captureLelData(chapterUrl: String, chapterId: Int): String = webViewMutex.withLock {
        val bridge = List(16) { ('a'..'z').random() }.joinToString("")
        var reloaded = false
        var captchaShown = false

        runWebView(120.seconds) {
            userAgent = headers["User-Agent"]!!
            blockImages = true
            setOriginMatchedHeader("X-Requested-With", "", siteOrigins)
            webMessageBridge(bridge, siteOrigins) { message ->
                val event = message.parseAs<ReaderEvent>()
                when {
                    event.lelData != null -> resolve(event.lelData)

                    event.lelError != null -> reject(Exception(event.lelError))

                    !event.challenge -> reject(Exception("Le site a répondu HTTP ${event.status} pour ce chapitre."))

                    !reloaded -> {
                        reloaded = true
                        evaluateJs("location.reload()")
                    }

                    showToUser() -> {
                        captchaShown = true
                        blockImages = false
                    }

                    else -> {}
                }
            }
            injectAtDocumentStart(readerHook(bridge, chapterId), siteOrigins)
            poll { if (captchaShown) showToUser() }
            onReceivedError { request, error ->
                if (request.isForMainFrame) reject(Exception(error.description.toString()))
            }
            loadUrl(chapterUrl)
        }
    }

    private fun readerHook(bridge: String, chapterId: Int) = """
        (function () {
            if (window != top) return;
            const post = (event) => window.$bridge.postMessage(JSON.stringify(event));

            const status = performance.getEntriesByType("navigation")[0].responseStatus;
            if (status >= 400) {
                let challenge = false;
                addEventListener("DOMContentLoaded", () => challenge = !!window._cf_chl_opt?.cType);
                addEventListener("load", () => post({ status, challenge }));
                return;
            }

            const original = window.fetch;
            window.fetch = function (input, init) {
                if (!String(input.url || input).includes("/lel/$chapterId.json")) return original.call(this, input, init);
                return original.call(this, input, init).then(
                    async (response) => {
                        if (response.ok) {
                            const data = await response.clone().text();
                            post(data ? { lelData: data } : { lelError: "Réponse vide du site" });
                        } else {
                            post({ lelError: "Le site a refusé les pages (HTTP " + response.status + ")" });
                        }
                        return response;
                    },
                    (error) => { post({ lelError: String(error) }); throw error; },
                );
            };

            new MutationObserver(() => [...document.querySelectorAll(".oui-avertissement-btn")].find((button) => button.offsetParent)?.click())
                .observe(document, { childList: true, subtree: true });
        })();
    """.trimIndent()

    companion object {
        private const val CHAPTER_SELECTOR = "li.chapitre div.chapitre_nom a[href*=/lecture-en-ligne/]"
        private val MANGA_PATH_REGEX = Regex("""/\d+(?:-\d+)?/[^/]+\.html""")
    }
}
