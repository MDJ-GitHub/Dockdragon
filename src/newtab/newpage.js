import { fetchText, configureBackground, navigate as navTo, imageUrl, wallpaperUrl, prefetchWallpapers } from './bridge.js';

const $ = (s) => document.querySelector(s);

/* ---------------- config ---------------- */
// Order here is the order in the dropdown. `suggest` is optional (engines without it show only your own history).
const ENGINES = {
  google:     { name: 'Google',     domain: 'google.com',     url: 'https://www.google.com/search?q=%s',   suggest: 'https://suggestqueries.google.com/complete/search?client=firefox&q=%s',
                images: 'https://www.google.com/search?tbm=isch&q=%s',          visual: 'https://lens.google.com/' },
  bing:       { name: 'Bing',       domain: 'bing.com',       url: 'https://www.bing.com/search?q=%s',     suggest: 'https://api.bing.com/osjson.aspx?query=%s',
                images: 'https://www.bing.com/images/search?q=%s',             visual: 'https://www.bing.com/visualsearch' },
  duckduckgo: { name: 'DuckDuckGo', domain: 'duckduckgo.com', url: 'https://duckduckgo.com/?q=%s',         suggest: 'https://duckduckgo.com/ac/?type=list&q=%s',
                images: 'https://duckduckgo.com/?q=%s&iax=images&ia=images',   visual: 'https://duckduckgo.com/?ia=images' },
  brave:      { name: 'Brave',      domain: 'brave.com',      url: 'https://search.brave.com/search?q=%s', suggest: 'https://search.brave.com/api/suggest?q=%s',
                images: 'https://search.brave.com/images?q=%s',                 visual: 'https://search.brave.com/images' },
  yahoo:      { name: 'Yahoo',      domain: 'yahoo.com',      url: 'https://search.yahoo.com/search?p=%s',
                images: 'https://images.search.yahoo.com/search/images?p=%s',   visual: 'https://images.search.yahoo.com/' },
  ecosia:     { name: 'Ecosia',     domain: 'ecosia.org',     url: 'https://www.ecosia.org/search?q=%s',   suggest: 'https://ac.ecosia.org/autocomplete?q=%s&type=list',
                images: 'https://www.ecosia.org/images?q=%s',                  visual: 'https://www.ecosia.org/images' },
  startpage:  { name: 'Startpage',  domain: 'startpage.com',  url: 'https://www.startpage.com/do/search?q=%s',
                images: 'https://www.startpage.com/do/search?cat=pics&q=%s',    visual: 'https://www.startpage.com/do/search?cat=pics' },
  qwant:      { name: 'Qwant',      domain: 'qwant.com',      url: 'https://www.qwant.com/?q=%s',
                images: 'https://www.qwant.com/?q=%s&t=images',                visual: 'https://www.qwant.com/?t=images' },
  yandex:     { name: 'Yandex',     domain: 'yandex.com',     url: 'https://yandex.com/search/?text=%s',   suggest: 'https://suggest.yandex.com/suggest-ff.cgi?part=%s',
                images: 'https://yandex.com/images/search?text=%s',             visual: 'https://yandex.com/images/' },
  youtube:    { name: 'YouTube',    domain: 'youtube.com',    url: 'https://www.youtube.com/results?search_query=%s', suggest: 'https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=%s',
                images: 'https://www.google.com/search?tbm=isch&q=%s',          visual: 'https://lens.google.com/' },
  wikipedia:  { name: 'Wikipedia',  domain: 'wikipedia.org',  url: 'https://en.wikipedia.org/w/index.php?search=%s', suggest: 'https://en.wikipedia.org/w/api.php?action=opensearch&search=%s',
                images: 'https://commons.wikimedia.org/w/index.php?search=%s&ns6=1', visual: 'https://commons.wikimedia.org/' },
};
// AI assistants: no API, just open the site with the question.
// `copy: true` also puts the question on the clipboard, for sites that may ignore the ?q= parameter.
const AIS = {
  chatgpt:    { name: 'ChatGPT',    domain: 'chatgpt.com',           home: 'https://chatgpt.com/',             url: 'https://chatgpt.com/?q=%s' },
  gemini:     { name: 'Gemini',     domain: 'gemini.google.com',     home: 'https://gemini.google.com/app',    url: 'https://gemini.google.com/app?q=%s', copy: true },
  claude:     { name: 'Claude',     domain: 'claude.ai',             home: 'https://claude.ai/new',            url: 'https://claude.ai/new?q=%s' },
  copilot:    { name: 'Copilot',    domain: 'copilot.microsoft.com', home: 'https://copilot.microsoft.com/',   url: 'https://copilot.microsoft.com/?q=%s' },
  perplexity: { name: 'Perplexity', domain: 'perplexity.ai',         home: 'https://www.perplexity.ai/',       url: 'https://www.perplexity.ai/search?q=%s' },
  grok:       { name: 'Grok',       domain: 'grok.com',              home: 'https://grok.com/',                url: 'https://grok.com/?q=%s', copy: true },
  deepseek:   { name: 'DeepSeek',   domain: 'deepseek.com',          home: 'https://chat.deepseek.com/',       url: 'https://chat.deepseek.com/?q=%s', copy: true },
  mistral:    { name: 'Le Chat',    domain: 'mistral.ai',            home: 'https://chat.mistral.ai/chat',     url: 'https://chat.mistral.ai/chat?q=%s', copy: true },
  qwen:       { name: 'Qwen',       domain: 'qwen.ai',               home: 'https://chat.qwen.ai/',            url: 'https://chat.qwen.ai/?q=%s', copy: true },
  kimi:       { name: 'Kimi',       domain: 'kimi.com',              home: 'https://www.kimi.com/',            url: 'https://www.kimi.com/', copy: true },
  metaai:     { name: 'Meta AI',    domain: 'meta.ai',               home: 'https://www.meta.ai/',             url: 'https://www.meta.ai/', copy: true },
  you:        { name: 'You.com',    domain: 'you.com',               home: 'https://you.com/',                 url: 'https://you.com/search?q=%s&tbm=youchat' },
};
const BG_QUERY = {
  nature: 'nature landscape', games: 'video game', space: 'space galaxy',
  city: 'city night', abstract: 'abstract', anime: 'anime',
};
const DEFAULTS = {
  theme: 'system',
  bg: 'nature',
  engine: 'google',
  ai: 'chatgpt',
  rows: 3,
  newTab: false,
  findImages: true,
  bgMode: 'random',   // 'daily' = one picture per day, 'random' = random one of bgCount per day
  bgCount: 8,
  cardW: 0,          // px; 0 = automatic (depends on the screen width)
  scrollSecs: 5,     // auto-scroll interval in seconds; 0 = off
  intro: true,       // start animation
  blur: true,        // frosted-glass blur behind the cards (turn it off if it shows seams)
  glass: 0,          // opacity (percent) of the search bar and side cards; 0 = theme default
  country: '',
  gcal: '',
  interests: null,   // null = not chosen yet (the interest picker is shown); otherwise a list of catalog ids
  customFeeds: [],   // RSS addresses added by hand
  bgMinutes: 20,     // background retrieval every N minutes; 0 = off
  backCount: 20,     // new stories per refresh
  backKeep: 60,      // stories held at once
  moreCount: 30,     // stories added by "Load more"
  backPic: 2048,     // largest picture to save (KB)
  shuffle: true,     // random card order on every tab
};

/* ---------------- interests: the catalog of sources ----------------
   One entry per interest; feeds are listed most popular first. A feed that is dead or blocked is simply skipped,
   so it is safe to add or remove lines. "{cc}" is replaced by the detected country code. */
const cat = (id, emoji, name, group, feeds) => ({ id, emoji, name, group, feeds });
const CATALOG = [
  // ---- News & society
  cat('local', '📍', 'Local news (my country)', 'News & society', [
    'https://news.google.com/rss?hl=en&gl={cc}&ceid={cc}:en']),
  cat('top', '📰', 'Top headlines', 'News & society', [
    'https://feeds.bbci.co.uk/news/rss.xml', 'https://feeds.npr.org/1001/rss.xml', 'https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml',
    'https://rss.cnn.com/rss/edition.rss', 'https://feeds.skynews.com/feeds/rss/home.xml', 'https://www.cbsnews.com/latest/rss/main',
    'https://abcnews.go.com/abcnews/topstories', 'https://www.theguardian.com/international/rss']),
  cat('world', '🌍', 'World news', 'News & society', [
    'https://feeds.bbci.co.uk/news/world/rss.xml', 'https://www.aljazeera.com/xml/rss/all.xml', 'https://www.theguardian.com/world/rss',
    'https://feeds.npr.org/1004/rss.xml', 'https://rss.dw.com/rdf/rss-en-all', 'https://www.france24.com/en/rss',
    'https://rss.nytimes.com/services/xml/rss/nyt/World.xml', 'https://feeds.skynews.com/feeds/rss/world.xml', 'https://www.africanews.com/feed/rss']),
  cat('politics', '🏛️', 'Politics', 'News & society', [
    'https://feeds.bbci.co.uk/news/politics/rss.xml', 'https://www.theguardian.com/politics/rss', 'https://feeds.npr.org/1014/rss.xml',
    'https://rss.nytimes.com/services/xml/rss/nyt/Politics.xml', 'https://thehill.com/feed/', 'https://www.politico.com/rss/politicopicks.xml',
    'https://foreignpolicy.com/feed/']),
  cat('war', '🪖', 'Wars & defense', 'News & society', [
    'https://feeds.bbci.co.uk/news/world/middle_east/rss.xml', 'https://feeds.bbci.co.uk/news/world/europe/rss.xml', 'https://www.twz.com/feed',
    'https://warontherocks.com/feed/', 'https://www.defensenews.com/arc/outboundfeeds/rss/?outputType=xml', 'https://breakingdefense.com/feed/',
    'https://www.militarytimes.com/arc/outboundfeeds/rss/?outputType=xml', 'https://www.navalnews.com/feed/', 'https://www.bellingcat.com/feed/']),
  cat('business', '💼', 'Business & economy', 'News & society', [
    'https://feeds.bbci.co.uk/news/business/rss.xml', 'https://www.cnbc.com/id/100003114/device/rss/rss.html', 'https://feeds.marketwatch.com/marketwatch/topstories/',
    'https://finance.yahoo.com/news/rssindex', 'https://www.economist.com/finance-and-economics/rss.xml', 'https://rss.nytimes.com/services/xml/rss/nyt/Business.xml']),
  cat('crypto', '₿', 'Crypto', 'News & society', [
    'https://www.coindesk.com/arc/outboundfeeds/rss/', 'https://cointelegraph.com/rss', 'https://decrypt.co/feed', 'https://bitcoinmagazine.com/.rss/full/']),
  cat('money', '💰', 'Personal finance', 'News & society', [
    'https://www.nerdwallet.com/blog/feed/', 'https://www.mrmoneymustache.com/feed/', 'https://www.thepennyhoarder.com/feed/']),
  cat('weather', '🌦️', 'Weather & disasters', 'News & society', [
    'https://www.theguardian.com/world/weather/rss', 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.atom', 'https://www.nhc.noaa.gov/index-at.xml',
    'https://www.spc.noaa.gov/products/spcacrss.xml', 'https://earthobservatory.nasa.gov/feeds/earth-observatory.rss', 'https://yaleclimateconnections.org/feed/']),
  cat('goodnews', '😊', 'Good news & oddities', 'News & society', [
    'https://www.goodnewsnetwork.org/feed/', 'https://www.odditycentral.com/feed', 'https://boingboing.net/feed', 'https://www.atlasobscura.com/feeds/latest',
    'https://www.theonion.com/rss']),

  cat('msn', 'Ⓜ️', 'MSN / Bing News', 'News & society', [
    'https://www.bing.com/news/search?format=rss&q=top+stories', 'https://www.bing.com/news/search?format=rss&q=world', 'https://www.bing.com/news/search?format=rss&q=technology', 'https://www.bing.com/news/search?format=rss&q=entertainment', 'https://www.bing.com/news/search?format=rss&q=sports']),
  cat('africa', '🦁', 'Africa', 'News & society', [
    'https://feeds.bbci.co.uk/news/world/africa/rss.xml', 'https://www.africanews.com/feed/rss', 'https://allafrica.com/tools/headlines/rdf/latest/headlines.rdf']),
  cat('mideast', '🕌', 'Middle East', 'News & society', [
    'https://feeds.bbci.co.uk/news/world/middle_east/rss.xml', 'https://www.aljazeera.com/xml/rss/all.xml', 'https://www.theguardian.com/world/middleeast/rss']),
  cat('europe', '🏰', 'Europe', 'News & society', [
    'https://feeds.bbci.co.uk/news/world/europe/rss.xml', 'https://www.theguardian.com/world/europe-news/rss', 'https://rss.dw.com/rdf/rss-en-eu']),
  cat('asia', '🏯', 'Asia', 'News & society', [
    'https://feeds.bbci.co.uk/news/world/asia/rss.xml', 'https://www.theguardian.com/world/asia/rss']),
  cat('americas', '🗽', 'Americas', 'News & society', [
    'https://feeds.bbci.co.uk/news/world/us_and_canada/rss.xml', 'https://feeds.bbci.co.uk/news/world/latin_america/rss.xml']),
  cat('energy', '⚡', 'Energy', 'News & society', [
    'https://oilprice.com/rss/main', 'https://www.renewableenergyworld.com/feed/', 'https://www.world-nuclear-news.org/rss']),
  cat('education', '🎓', 'Education', 'News & society', [
    'https://www.theguardian.com/education/rss', 'https://feeds.bbci.co.uk/news/education/rss.xml']),
  cat('careers', '🧑‍💼', 'Work & careers', 'News & society', [
    'https://www.theguardian.com/money/work-and-careers/rss', 'https://hbr.org/resources/xml/atom/tip.xml']),
  cat('law', '⚖️', 'Law & justice', 'News & society', [
    'https://www.theguardian.com/law/rss', 'https://abovethelaw.com/feed/']),
  cat('parenting', '👨‍👩‍👧', 'Family & parenting', 'News & society', [
    'https://www.theguardian.com/lifeandstyle/family/rss', 'https://www.scarymommy.com/rss']),
  cat('outdoors', '🏕️', 'Outdoors & adventure', 'News & society', [
    'https://www.outsideonline.com/feed/', 'https://www.fieldandstream.com/feed/']),

  // ---- Games & entertainment
  cat('gaming', '🎮', 'Video games', 'Games & entertainment', [
    'https://www.polygon.com/rss/index.xml', 'https://www.rockpapershotgun.com/feed', 'https://www.eurogamer.net/feed', 'https://www.gamespot.com/feeds/mashup/',
    'https://www.pcgamer.com/rss/', 'https://www.gamesradar.com/rss/', 'https://feeds.ign.com/ign/all', 'https://kotaku.com/rss', 'https://www.destructoid.com/feed/',
    'https://www.vg247.com/feed', 'https://www.gamesindustry.biz/feed', 'https://www.gematsu.com/feed', 'https://store.steampowered.com/feeds/news.xml']),
  cat('consoles', '🕹️', 'Consoles', 'Games & entertainment', [
    'https://www.nintendolife.com/feeds/latest', 'https://www.pushsquare.com/feeds/latest', 'https://www.purexbox.com/feeds/latest',
    'https://nintendoeverything.com/feed/', 'https://www.timeextension.com/feeds/latest']),
  cat('retro', '👾', 'Retro gaming', 'Games & entertainment', [
    'https://www.timeextension.com/feeds/latest', 'https://www.hardcoregaming101.net/feed/', 'https://www.reddit.com/r/retrogaming/top/.rss?t=week']),
  cat('emulators', '💾', 'Emulators', 'Games & entertainment', [
    'https://dolphin-emu.org/blog/feeds/', 'https://www.libretro.com/index.php/feed/', 'https://github.com/PCSX2/pcsx2/releases.atom', 'https://github.com/RPCS3/rpcs3/releases.atom',
    'https://github.com/libretro/RetroArch/releases.atom', 'https://github.com/hrydgard/ppsspp/releases.atom', 'https://github.com/stenzek/duckstation/releases.atom',
    'https://github.com/cemu-project/Cemu/releases.atom', 'https://github.com/xemu-project/xemu/releases.atom', 'https://github.com/melonDS-emu/melonDS/releases.atom',
    'https://github.com/mgba-emu/mgba/releases.atom', 'https://github.com/Vita3K/Vita3K/releases.atom', 'https://www.reddit.com/r/emulation/top/.rss?t=week']),
  cat('esports', '🏆', 'Esports', 'Games & entertainment', [
    'https://dotesports.com/feed', 'https://www.reddit.com/r/esports/top/.rss?t=week', 'https://www.reddit.com/r/leagueoflegends/top/.rss?t=day']),
  cat('boardgames', '🎲', 'Board & tabletop games', 'Games & entertainment', [
    'https://www.reddit.com/r/boardgames/top/.rss?t=week', 'https://www.reddit.com/r/dnd/top/.rss?t=week', 'https://www.reddit.com/r/tabletopgamedesign/top/.rss?t=month']),
  cat('anime', '🍥', 'Anime & manga', 'Games & entertainment', [
    'https://www.animenewsnetwork.com/all/rss.xml', 'https://myanimelist.net/rss/news.xml', 'https://animecorner.me/feed/', 'https://www.siliconera.com/feed/',
    'https://www.otakuusamagazine.com/feed/', 'https://cr-news-api-service.prd.crunchyrollsvc.com/v1/en-US/rss']),
  cat('cartoons', '🖍️', 'Cartoons & comics', 'Games & entertainment', [
    'https://www.cartoonbrew.com/feed', 'https://www.cbr.com/feed/', 'https://bleedingcool.com/feed/', 'https://xkcd.com/rss.xml', 'https://theoatmeal.com/feed/rss',
    'https://www.penny-arcade.com/feed', 'https://www.smbc-comics.com/comic/rss', 'https://explosm.net/rss.xml']),
  cat('movies', '🎬', 'Movies', 'Games & entertainment', [
    'https://variety.com/feed/', 'https://www.hollywoodreporter.com/feed/', 'https://deadline.com/feed/', 'https://collider.com/feed/', 'https://www.slashfilm.com/feed/',
    'https://www.indiewire.com/feed/', 'https://screenrant.com/feed/', 'https://www.rogerebert.com/feed', 'https://www.firstshowing.net/feed/']),
  cat('tv', '📺', 'TV & streaming', 'Games & entertainment', [
    'https://tvline.com/feed/', 'https://www.vulture.com/rss/index.xml', 'https://www.avclub.com/rss', 'https://www.denofgeek.com/feed/', 'https://deadline.com/category/tv/feed/']),
  cat('music', '🎵', 'Music', 'Games & entertainment', [
    'https://pitchfork.com/feed/feed-news/rss', 'https://www.rollingstone.com/feed/', 'https://www.billboard.com/feed/', 'https://www.nme.com/feed',
    'https://www.stereogum.com/feed/', 'https://consequence.net/feed/', 'https://loudwire.com/feed/']),
  cat('memes', '😂', 'Memes & internet culture', 'Games & entertainment', [
    'https://knowyourmeme.com/newsfeed.rss', 'https://www.reddit.com/r/memes/top/.rss?t=day', 'https://www.reddit.com/r/ProgrammerHumor/top/.rss?t=day',
    'https://www.reddit.com/r/mildlyinteresting/top/.rss?t=day']),

  // ---- Tech & computers
  cat('tech', '📱', 'Tech news', 'Tech & computers', [
    'https://www.theverge.com/rss/index.xml', 'https://feeds.arstechnica.com/arstechnica/index', 'https://techcrunch.com/feed/', 'https://www.wired.com/feed/rss',
    'https://www.engadget.com/rss.xml', 'https://gizmodo.com/rss', 'https://www.cnet.com/rss/news/', 'https://www.techradar.com/rss', 'https://mashable.com/feeds/rss/all',
    'https://www.zdnet.com/news/rss.xml', 'https://hnrss.org/frontpage', 'https://rss.slashdot.org/Slashdot/slashdotMain']),
  cat('hardware', '🖥️', 'PC hardware', 'Tech & computers', [
    'https://www.tomshardware.com/feeds/all', 'https://www.techpowerup.com/rss/news', 'https://videocardz.com/feed', 'https://www.techspot.com/backend.xml',
    'https://wccftech.com/feed/', 'https://www.windowscentral.com/rss', 'https://www.pcworld.com/feed', 'https://www.neowin.net/news/rss/', 'https://www.phoronix.com/rss.php']),
  cat('linux', '🐧', 'Linux & open source', 'Tech & computers', [
    'https://www.phoronix.com/rss.php', 'https://9to5linux.com/feed', 'https://www.omgubuntu.co.uk/feed', 'https://itsfoss.com/feed/', 'https://lwn.net/headlines/rss',
    'https://www.gamingonlinux.com/article_rss.php']),
  cat('apple', '🍎', 'Apple', 'Tech & computers', [
    'https://9to5mac.com/feed/', 'https://feeds.macrumors.com/MacRumors-All', 'https://www.theverge.com/apple/rss/index.xml']),
  cat('android', '🤖', 'Android & Google', 'Tech & computers', [
    'https://9to5google.com/feed/', 'https://www.androidauthority.com/feed/', 'https://www.androidpolice.com/feed/', 'https://blog.google/rss/']),
  cat('ai', '🧠', 'AI', 'Tech & computers', [
    'https://www.technologyreview.com/feed/', 'https://venturebeat.com/category/ai/feed/', 'https://openai.com/news/rss.xml', 'https://huggingface.co/blog/feed.xml',
    'https://blog.google/technology/ai/rss/', 'https://www.reddit.com/r/LocalLLaMA/top/.rss?t=day']),
  cat('security', '🔐', 'Cybersecurity', 'Tech & computers', [
    'https://krebsonsecurity.com/feed/', 'https://www.bleepingcomputer.com/feed/', 'https://feeds.feedburner.com/TheHackersNews', 'https://www.schneier.com/feed/atom/',
    'https://www.darkreading.com/rss.xml', 'https://www.theregister.com/security/headlines.atom']),
  cat('programming', '💻', 'Programming', 'Tech & computers', [
    'https://dev.to/feed', 'https://lobste.rs/rss', 'https://github.blog/feed/', 'https://stackoverflow.blog/feed/', 'https://css-tricks.com/feed/',
    'https://www.smashingmagazine.com/feed/', 'https://www.freecodecamp.org/news/rss/', 'https://realpython.com/atom.xml', 'https://www.infoq.com/feed/']),
  cat('social', '💬', 'Social media', 'Tech & computers', [
    'https://www.socialmediatoday.com/feeds/news/', 'https://www.socialmediaexaminer.com/feed/', 'https://techcrunch.com/category/social/feed/', 'https://blog.youtube/rss/',
    'https://buffer.com/resources/rss/', 'https://knowyourmeme.com/newsfeed.rss']),
  cat('engineering', '⚙️', 'Engineering & industry', 'Tech & computers', [
    'https://spectrum.ieee.org/feeds/feed.rss', 'https://interestingengineering.com/feed', 'https://newatlas.com/index.rss', 'https://hackaday.com/blog/feed/',
    'https://www.engineering.com/feed/', 'https://www.machinedesign.com/rss.xml']),
  cat('makers', '🔧', 'Makers & DIY electronics', 'Tech & computers', [
    'https://hackaday.com/blog/feed/', 'https://makezine.com/feed/', 'https://blog.adafruit.com/feed/', 'https://blog.arduino.cc/feed/', 'https://www.raspberrypi.com/news/feed/']),

  // ---- Science & nature
  cat('science', '🔬', 'Science', 'Science & nature', [
    'https://www.sciencedaily.com/rss/all.xml', 'https://phys.org/rss-feed/', 'https://www.nature.com/nature.rss', 'https://www.science.org/rss/news_current.xml',
    'https://www.newscientist.com/feed/home/', 'https://api.quantamagazine.org/feed/', 'https://www.livescience.com/feeds/all', 'https://feeds.arstechnica.com/arstechnica/science',
    'https://www.smithsonianmag.com/rss/latest_articles/']),
  cat('space', '🔭', 'Astronomy & space', 'Science & nature', [
    'https://www.nasa.gov/feed/', 'https://www.space.com/feeds/all', 'https://www.universetoday.com/feed', 'https://spacenews.com/feed/', 'https://skyandtelescope.org/feed/',
    'https://earthsky.org/feed/', 'https://apod.nasa.gov/apod.rss', 'https://www.nasaspaceflight.com/feed/', 'https://spaceflightnow.com/feed/', 'https://www.planetary.org/rss/articles']),
  cat('nature', '🌿', 'Nature & environment', 'Science & nature', [
    'https://www.theguardian.com/environment/rss', 'https://news.mongabay.com/feed/', 'https://grist.org/feed/', 'https://www.carbonbrief.org/feed/', 'https://www.earth.com/feed/',
    'https://inhabitat.com/feed/', 'https://phys.org/rss-feed/earth-news/', 'https://cleantechnica.com/feed/']),
  cat('animals', '🦊', 'Animals & wildlife', 'Science & nature', [
    'https://www.reddit.com/r/aww/top/.rss?t=day', 'https://www.reddit.com/r/NatureIsFuckingLit/top/.rss?t=day', 'https://www.reddit.com/r/Naturewasmetal/top/.rss?t=week',
    'https://phys.org/rss-feed/biology-news/', 'https://news.mongabay.com/feed/']),
  cat('history', '🏛', 'History & archaeology', 'Science & nature', [
    'https://www.smithsonianmag.com/rss/history/', 'https://www.ancient-origins.net/rss.xml', 'https://www.archaeology.org/feed', 'https://www.reddit.com/r/history/top/.rss?t=week']),
  cat('psychology', '🧩', 'Psychology & mind', 'Science & nature', [
    'https://www.psypost.org/feed', 'https://neurosciencenews.com/feed/', 'https://www.mindful.org/feed/', 'https://aeon.co/feed.rss']),

  // ---- Sports
  cat('sports', '🏅', 'Sports (general)', 'Sports', [
    'https://feeds.bbci.co.uk/sport/rss.xml', 'https://www.espn.com/espn/rss/news', 'https://www.theguardian.com/sport/rss', 'https://www.cbssports.com/rss/headlines/',
    'https://sports.yahoo.com/rss/', 'https://www.skysports.com/rss/12040']),
  cat('football', '⚽', 'Football (soccer)', 'Sports', [
    'https://feeds.bbci.co.uk/sport/football/rss.xml', 'https://www.espn.com/espn/rss/soccer/news', 'https://www.theguardian.com/football/rss',
    'https://www.reddit.com/r/soccer/top/.rss?t=day']),
  cat('basketball', '🏀', 'Basketball', 'Sports', [
    'https://www.espn.com/espn/rss/nba/news', 'https://www.cbssports.com/rss/headlines/nba/', 'https://www.reddit.com/r/nba/top/.rss?t=day']),
  cat('ussports', '🏈', 'NFL, MLB & NHL', 'Sports', [
    'https://www.espn.com/espn/rss/nfl/news', 'https://www.mlb.com/feeds/news/rss.xml', 'https://www.espn.com/espn/rss/nhl/news', 'https://www.cbssports.com/rss/headlines/nfl/']),
  cat('motorsport', '🏎️', 'Formula 1 & motorsport', 'Sports', [
    'https://www.autosport.com/rss/feed/all', 'https://www.motorsport.com/rss/all/news/', 'https://www.racefans.net/feed/', 'https://www.formula1.com/content/fom-website/en/latest/all.xml',
    'https://www.crash.net/rss']),
  cat('tennis', '🎾', 'Tennis & golf', 'Sports', [
    'https://feeds.bbci.co.uk/sport/tennis/rss.xml', 'https://feeds.bbci.co.uk/sport/golf/rss.xml', 'https://www.espn.com/espn/rss/tennis/news']),
  cat('combat', '🥊', 'MMA & boxing', 'Sports', [
    'https://www.mmafighting.com/rss/current', 'https://mmajunkie.usatoday.com/feed', 'https://feeds.bbci.co.uk/sport/boxing/rss.xml']),
  cat('cricket', '🏏', 'Cricket & rugby', 'Sports', [
    'https://www.espncricinfo.com/rss/content/story/feeds/0.xml', 'https://feeds.bbci.co.uk/sport/cricket/rss.xml', 'https://feeds.bbci.co.uk/sport/rugby-union/rss.xml']),
  cat('fitness', '🏃', 'Fitness & running', 'Sports', [
    'https://www.runnersworld.com/rss/all.xml/', 'https://www.menshealth.com/rss/all.xml/', 'https://www.womenshealthmag.com/rss/all.xml/', 'https://bikerumor.com/feed/']),

  // ---- Culture & media
  cat('books', '📚', 'Books & writing', 'Culture & media', [
    'https://lithub.com/feed/', 'https://bookriot.com/feed/', 'https://reactormag.com/feed/', 'https://www.openculture.com/feed']),
  cat('art', '🎨', 'Art & museums', 'Culture & media', [
    'https://news.artnet.com/feed', 'https://hyperallergic.com/feed/', 'https://www.theartnewspaper.com/rss', 'https://www.thisiscolossal.com/feed/', 'https://www.booooooom.com/feed/']),
  cat('design', '📐', 'Design & architecture', 'Culture & media', [
    'https://www.dezeen.com/feed/', 'https://www.designboom.com/feed/', 'https://www.archdaily.com/feed', 'https://www.creativebloq.com/feed']),
  cat('photo', '📷', 'Photography', 'Culture & media', [
    'https://petapixel.com/feed/', 'https://www.dpreview.com/feeds/news.xml', 'https://fstoppers.com/rss.xml', 'https://digital-photography-school.com/feed/']),
  cat('beauty', '💄', 'Beauty & skincare', 'Culture & media', [
    'https://www.allure.com/feed/rss', 'https://www.elle.com/rss/all.xml/', 'https://www.glamour.com/feed/rss', 'https://www.cosmopolitan.com/rss/all.xml/',
    'https://www.reddit.com/r/SkincareAddiction/top/.rss?t=week', 'https://www.reddit.com/r/MakeupAddiction/top/.rss?t=week']),
  cat('fashion', '👗', 'Fashion', 'Culture & media', [
    'https://www.vogue.com/feed/rss', 'https://www.harpersbazaar.com/rss/all.xml/', 'https://fashionista.com/.rss/full/', 'https://www.businessoffashion.com/arc/outboundfeeds/rss/',
    'https://sneakernews.com/feed/']),
  cat('thinking', '💡', 'Ideas & long reads', 'Culture & media', [
    'https://theconversation.com/global/home.atom', 'https://aeon.co/feed.rss', 'https://bigthink.com/feed/', 'https://www.openculture.com/feed']),

  // ---- Lifestyle & home
  cat('home', '🏠', 'Home, DIY & everyday life', 'Lifestyle & home', [
    'https://lifehacker.com/feed/rss', 'https://www.apartmenttherapy.com/main.rss', 'https://www.familyhandyman.com/feed/', 'https://www.thisoldhouse.com/feed',
    'https://www.nytimes.com/wirecutter/rss/', 'https://www.reddit.com/r/DIY/top/.rss?t=week', 'https://www.reddit.com/r/lifehacks/top/.rss?t=week']),
  cat('food', '🍳', 'Food & cooking', 'Lifestyle & home', [
    'https://www.seriouseats.com/atom.xml', 'https://www.bonappetit.com/feed/rss', 'https://www.eater.com/rss/index.xml', 'https://smittenkitchen.com/feed/',
    'https://www.budgetbytes.com/feed/', 'https://minimalistbaker.com/feed/', 'https://food52.com/blog.rss']),
  cat('garden', '🌱', 'Gardening', 'Lifestyle & home', [
    'https://www.epicgardening.com/feed/', 'https://www.gardeningknowhow.com/feed', 'https://www.reddit.com/r/gardening/top/.rss?t=week', 'https://www.reddit.com/r/houseplants/top/.rss?t=week']),
  cat('pets', '🐶', 'Pets', 'Lifestyle & home', [
    'https://www.reddit.com/r/dogs/top/.rss?t=week', 'https://www.reddit.com/r/cats/top/.rss?t=week', 'https://www.reddit.com/r/aww/top/.rss?t=day', 'https://www.reddit.com/r/Aquariums/top/.rss?t=week']),
  cat('health', '🩺', 'Health & wellbeing', 'Lifestyle & home', [
    'https://feeds.bbci.co.uk/news/health/rss.xml', 'https://feeds.npr.org/1128/rss.xml', 'https://medlineplus.gov/feeds/news_en.xml', 'https://www.who.int/rss-feeds/news-english.xml']),

  // ---- Hobbies & collecting
  cat('collectibles', '🧸', 'Collectibles & toys', 'Hobbies & collecting', [
    'https://www.cardboardconnection.com/feed', 'https://www.beckett.com/news/feed/', 'https://sneakernews.com/feed/', 'https://www.reddit.com/r/funkopop/top/.rss?t=week',
    'https://www.reddit.com/r/Pokemoncards/top/.rss?t=week', 'https://www.reddit.com/r/hotwheels/top/.rss?t=week', 'https://www.reddit.com/r/vinyl/top/.rss?t=week']),
  cat('antiques', '🏺', 'Antiques & auctions', 'Hobbies & collecting', [
    'https://www.antiquetrader.com/feed', 'https://www.invaluable.com/blog/feed/', 'https://www.reddit.com/r/Antiques/top/.rss?t=week', 'https://www.reddit.com/r/whatisthisthing/top/.rss?t=week',
    'https://www.reddit.com/r/Pottery/top/.rss?t=week']),
  cat('coins', '🪙', 'Coins, stamps & watches', 'Hobbies & collecting', [
    'https://coinweek.com/feed/', 'https://www.coinnews.net/feed/', 'https://www.hodinkee.com/articles/rss.xml', 'https://www.fratellowatches.com/feed/',
    'https://www.reddit.com/r/coins/top/.rss?t=week', 'https://www.reddit.com/r/Watches/top/.rss?t=week']),
  cat('lego', '🧱', 'LEGO & models', 'Hobbies & collecting', [
    'https://brickset.com/feed', 'https://www.brothers-brick.com/feed/', 'https://www.reddit.com/r/lego/top/.rss?t=week', 'https://www.reddit.com/r/modelmakers/top/.rss?t=week']),

  // ---- Vehicles & travel
  cat('cars', '🚗', 'Cars', 'Vehicles & travel', [
    'https://www.autoblog.com/rss.xml', 'https://www.motor1.com/rss/articles/all/', 'https://www.caranddriver.com/rss/all.xml/', 'https://jalopnik.com/rss',
    'https://www.thedrive.com/feed', 'https://www.autocar.co.uk/rss', 'https://www.carscoops.com/feed/', 'https://www.roadandtrack.com/rss/all.xml/']),
  cat('ev', '🔋', 'Electric vehicles', 'Vehicles & travel', [
    'https://electrek.co/feed/', 'https://insideevs.com/rss/news/all/', 'https://cleantechnica.com/feed/']),
  cat('bikes', '🏍️', 'Motorcycles & bikes', 'Vehicles & travel', [
    'https://www.rideapart.com/rss/articles/all/', 'https://bikerumor.com/feed/', 'https://feeds.bbci.co.uk/sport/cycling/rss.xml', 'https://www.reddit.com/r/motorcycles/top/.rss?t=week']),
  cat('aviation', '✈️', 'Aviation', 'Vehicles & travel', [
    'https://simpleflying.com/feed/', 'https://www.avweb.com/feed/', 'https://www.twz.com/feed', 'https://www.reddit.com/r/aviation/top/.rss?t=week']),
  cat('travel', '🧳', 'Travel', 'Vehicles & travel', [
    'https://www.cntraveler.com/feed/rss', 'https://www.theguardian.com/travel/rss', 'https://www.atlasobscura.com/feeds/latest', 'https://www.nomadicmatt.com/feed/',
    'https://skift.com/feed/', 'https://thepointsguy.com/feed/']),
];
const ALL_CATALOG_URLS = new Set(CATALOG.flatMap((c) => c.feeds));
const MAX_FEEDS = 40;  // upper limit of feeds loaded at once (picked evenly across your interests)

/* ---------------- storage ---------------- */
function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage can be unavailable */ }
}
let settings = { ...DEFAULTS, ...load('newpage.settings', {}) };
// Older versions kept one flat feed list: whatever was added by hand becomes a custom feed, and the
// interest picker is shown once so that the page can be set up from the catalog.
if (!Array.isArray(settings.customFeeds)) {
  settings.customFeeds = settings.feedsCustom && Array.isArray(settings.feeds)
    ? settings.feeds.filter((u) => typeof u === 'string' && u && !ALL_CATALOG_URLS.has(u)) : [];
}
if (Array.isArray(settings.interests)) settings.interests = settings.interests.filter((id) => CATALOG.some((c) => c.id === id));
delete settings.feeds;
delete settings.feedsCustom;
const persist = () => save('newpage.settings', settings);
if (settings.intro) {
  document.documentElement.classList.add('intro');
  setTimeout(() => document.documentElement.classList.remove('intro'), 2000);
}
const navigate = (url) => navTo(url, !!settings.newTab); // honours "open results in a new tab"

function cacheGet(key, ttl) {
  const c = load(key, null);
  return c && Date.now() - c.t < ttl ? c.v : null;
}
const cacheSet = (key, v) => save(key, { t: Date.now(), v });

/* ---------------- toast ---------------- */
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3500);
}

/* ---------------- theme ---------------- */
const applyTheme = () => { document.documentElement.dataset.theme = settings.theme; };

const applyBlur = () => { document.documentElement.dataset.blur = settings.blur ? 'on' : 'off'; };
const applyGlass = () => {
  const g = Number(settings.glass);
  const root = document.documentElement.style;
  if (g > 0) root.setProperty('--glass-a', String(g / 100)); else root.removeProperty('--glass-a');
};

/* ---------------- background: one picture per day, or a random one of several per day ---------------- */
const seedFor = (str) => {
  let h = 2166136261;
  for (const c of str) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h >>> 0).toString(36).padStart(6, '0').slice(0, 6);
};
const todayKey = () => { const d = new Date(); return dayKey(d.getFullYear(), d.getMonth(), d.getDate()); };

const bgPerDay = () => (settings.bgMode === 'daily' ? 1 : Math.min(20, Math.max(2, Math.round(Number(settings.bgCount)) || 8)));

async function fetchDailyWallpapers(day, prev) {
  const n = bgPerDay();
  // Skip yesterday's eight so the next day always looks different.
  const exclude = new Set(prev && prev.cat === settings.bg ? prev.list : []);
  let list = [];
  try {
    const cats = settings.bg === 'anime' ? '010' : '100';
    const url = 'https://wallhaven.cc/api/v1/search?q=' + encodeURIComponent(BG_QUERY[settings.bg] || 'nature') +
      `&categories=${cats}&purity=100&sorting=random&seed=${seedFor(day + settings.bg)}&atleast=1920x1080&ratios=16x9`;
    const json = JSON.parse(await fetchText(url));
    list = json.data.map((d) => d.path).filter((u) => !exclude.has(u)).slice(0, n);
  } catch { /* fall through to the fallback below */ }
  for (let i = list.length; i < n; i++) list.push(`https://picsum.photos/seed/${day}-${settings.bg}-${i}/1920/1080`);
  const w = { day, cat: settings.bg, n, list };
  save('newpage.wall', w);
  return w;
}

async function loadBackground() {
  if (!Array.isArray(settings.interests)) return; // first setup: stay on the plain grey
  if (settings.bg === 'plain') {               // just the page colour, no pictures
    const bg = $('#bg');
    bg.classList.remove('ready');
    bg.style.backgroundImage = '';
    prefetchWallpapers([]);                    // frees the stored pictures
    return;
  }
  const day = todayKey();
  let w = load('newpage.wall', null);
  if (!w || w.day !== day || w.cat !== settings.bg || w.n !== bgPerDay()) w = await fetchDailyWallpapers(day, w);

  // random pick on every open, never the same one twice in a row
  const last = load('newpage.wallLast', -1);
  let i;
  do { i = Math.floor(Math.random() * w.list.length); } while (i === last && w.list.length > 1);
  save('newpage.wallLast', i);

  const src = w.list[i];
  const fallback = `https://picsum.photos/seed/${day}-${settings.bg}-${i}/1920/1080`;
  const show = (u) => new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const bg = $('#bg');
      bg.style.backgroundImage = `url("${u}")`;
      bg.classList.add('ready');
      resolve();
    };
    img.onerror = reject;
    img.src = u;
  });
  try { await show(await wallpaperUrl(src)); }
  catch { try { await show(await wallpaperUrl(fallback)); } catch { /* keep the plain background */ } }
  // the rest of today's pictures are stored in the background, so later tabs show instantly
  prefetchWallpapers(w.list);
}

/* ---------------- search + suggestions ---------------- */
const q = $('#q');
const suggBox = $('#sugg');
let suggSeq = 0, suggTimer, active = -1, lastRemote = [];

/* remembered searches */
const HIST_KEY = 'newpage.history';
const RESULT_SLOTS = 10;  // engine suggestions
const MATCH_SLOTS = 4;    // remembered searches pinned to the top while typing
const RECENT_SLOTS = 6;   // right column: latest searches
const MAX_HIST = 100;
let searches = load(HIST_KEY, []);

function remember(text) {
  const k = text.toLowerCase();
  const hit = searches.find((h) => h.q.toLowerCase() === k);
  if (hit) { hit.t = Date.now(); hit.n = (hit.n || 1) + 1; hit.q = text; }
  else searches.push({ q: text, t: Date.now(), n: 1 });
  searches.sort((a, b) => b.t - a.t);
  searches = searches.slice(0, MAX_HIST);
  save(HIST_KEY, searches);
}
function forget(text) {
  searches = searches.filter((h) => h.q !== text);
  save(HIST_KEY, searches);
}
// "mega man" -> "mega man zero 4": past searches that start with what you typed come first,
// then ones that merely contain it. Within each group: most-searched, then most recent.
function matches(typed) {
  const k = typed.toLowerCase();
  const rank = (a, b) => (b.n || 1) - (a.n || 1) || b.t - a.t;
  const starts = searches.filter((h) => h.q.toLowerCase().startsWith(k)).sort(rank);
  const has = searches.filter((h) => !h.q.toLowerCase().startsWith(k) && h.q.toLowerCase().includes(k)).sort(rank);
  return [...starts, ...has].slice(0, MATCH_SLOTS).map((h) => h.q);
}

/* small icons in front of the engine and AI selectors */
const iconUrl = (domain) => `https://icons.duckduckgo.com/ip3/${domain}.ico`;
function letterIcon(name) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="#6b7280"/><text x="8" y="12" font-size="10" text-anchor="middle" fill="#fff" font-family="sans-serif">${name[0]}</text></svg>`;
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
}
function setIcon(img, item) {
  const fallback = () => { img.onerror = null; img.src = letterIcon(item.name); };
  img.onerror = fallback;
  imageUrl(iconUrl(item.domain)).then((u) => { img.src = u; }, fallback);
}

function makeDropdown(root, entries, current, onPick) {
  const ids = Object.keys(entries);
  let value = current, active = -1;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dd-btn';
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  const ico = Object.assign(document.createElement('img'), { className: 'ico', alt: '' });
  const label = document.createElement('span');
  const chev = document.createElement('i');
  chev.className = 'chev';
  btn.append(ico, label, chev);

  const list = document.createElement('ul');
  list.className = 'dd-list';
  list.setAttribute('role', 'listbox');
  const items = ids.map((id) => {
    const li = document.createElement('li');
    li.setAttribute('role', 'option');
    const i = Object.assign(document.createElement('img'), { className: 'ico', alt: '' });
    setIcon(i, entries[id]);
    const t = document.createElement('span');
    t.textContent = entries[id].name;
    li.append(i, t);
    li.addEventListener('click', () => pick(id));
    return li;
  });
  list.append(...items);
  root.append(btn, list);

  const isOpen = () => list.classList.contains('open');
  const mark = () => items.forEach((li, i) => li.classList.toggle('active', i === active));
  function render() {
    setIcon(ico, entries[value]);
    label.textContent = entries[value].name;
    items.forEach((li, i) => li.setAttribute('aria-selected', String(ids[i] === value)));
  }
  function open() { list.classList.add('open'); btn.setAttribute('aria-expanded', 'true'); active = ids.indexOf(value); mark(); }
  function close() { list.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); }
  function pick(id) { value = id; render(); close(); onPick(id); btn.focus(); }

  btn.addEventListener('click', () => (isOpen() ? close() : open()));
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen()) { open(); return; }
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + ids.length) % ids.length;
      mark();
    } else if (e.key === 'Enter' && isOpen()) {
      e.preventDefault();
      pick(ids[active]);
    } else if (e.key === 'Escape') close();
  });
  document.addEventListener('click', (e) => { if (!root.contains(e.target)) close(); });
  render();
}

function fillEngines() {
  makeDropdown($('#engineDd'), ENGINES, settings.engine, (id) => {
    settings.engine = id;
    persist();
    if (q.value.trim()) suggest(q.value.trim());
  });
}

const looksLikeUrl = (t) => /^https?:\/\//i.test(t) || /^[^\s/]+\.[a-z]{2,}(\/\S*)?$/i.test(t);

function go(text) {
  const t = text.trim();
  if (!t) return;
  if (looksLikeUrl(t)) { navigate(/^https?:\/\//i.test(t) ? t : 'https://' + t); return; }
  remember(t);
  navigate(ENGINES[settings.engine].url.replace('%s', encodeURIComponent(t)));
}

function fillAis() {
  makeDropdown($('#aiDd'), AIS, settings.ai, (id) => { settings.ai = id; persist(); });
}

async function goAi(text) {
  const t = text.trim();
  const ai = AIS[settings.ai];
  if (!t) { navigate(ai.home); return; }
  if (ai.copy) { try { await navigator.clipboard.writeText(t); } catch { /* clipboard may be blocked */ } }
  navigate(ai.url.replace('%s', encodeURIComponent(t)));
}
$('#aiGo').addEventListener('click', () => goAi(q.value));

/* suggestion dropdown: suggestions on the left, latest searches on the right */
function hideSugg() { suggBox.classList.remove('open'); active = -1; }

function clockIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const c = document.createElementNS(ns, 'circle');
  c.setAttribute('cx', '12'); c.setAttribute('cy', '12'); c.setAttribute('r', '8');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M12 8v4l3 2');
  svg.append(c, p);
  return svg;
}

function makeItem(text, remembered) {
  const li = document.createElement('li');
  li.setAttribute('role', 'option');
  if (remembered) li.append(clockIcon());
  const span = document.createElement('span');
  span.textContent = text;
  li.append(span);
  if (remembered) {
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '×';
    x.setAttribute('aria-label', 'Remove from recent searches');
    li.append(x);
  }
  li.addEventListener('mousedown', (e) => {
    e.preventDefault();
    if (e.target.closest('button')) { forget(text); refreshSugg(); } else go(text);
  });
  return li;
}

function column(title, items) {
  const sec = document.createElement('section');
  sec.className = 'col';
  const h = document.createElement('h4');
  h.textContent = title;
  const ul = document.createElement('ul');
  ul.setAttribute('role', 'listbox');
  ul.append(...items);
  sec.append(h, ul);
  return sec;
}

function showSugg(typed, remote) {
  suggBox.replaceChildren();
  active = -1;
  const mine = typed ? matches(typed) : [];
  const seen = new Set(mine.map((s) => s.toLowerCase()));
  const left = [
    ...mine.map((t) => makeItem(t, true)),
    ...remote.filter((s) => !seen.has(s.toLowerCase())).map((t) => makeItem(t, false)),
  ].slice(0, MATCH_SLOTS + RESULT_SLOTS);
  const recent = searches.slice(0, RECENT_SLOTS).map((h) => makeItem(h.q, true));
  const cols = [];
  if (left.length) cols.push(column('Suggestions', left));
  if (recent.length) cols.push(column('Recent searches', recent));
  if (!cols.length) { hideSugg(); return; }
  suggBox.classList.toggle('single', cols.length === 1);
  suggBox.append(...cols);
  suggBox.classList.add('open');
}

function refreshSugg() {
  const v = q.value.trim();
  showSugg(v, v ? lastRemote : []);
}

async function suggest(v) {
  const seq = ++suggSeq;
  const tpl = ENGINES[settings.engine].suggest;
  if (!tpl) { lastRemote = []; showSugg(v, []); return; } // this engine has no suggestion service
  try {
    const json = JSON.parse(await fetchText(tpl.replace('%s', encodeURIComponent(v))));
    if (seq !== suggSeq) return;
    lastRemote = (json[1] || []).map((x) => (typeof x === 'string' ? x : x.phrase || '')).filter(Boolean).slice(0, RESULT_SLOTS);
    showSugg(v, lastRemote);
  } catch { /* keep whatever is showing */ }
}

q.addEventListener('input', () => {
  clearTimeout(suggTimer);
  suggSeq++;
  const v = q.value.trim();
  // remembered searches show instantly; engine suggestions follow
  const kept = v ? lastRemote.filter((s) => s.toLowerCase().includes(v.toLowerCase())) : [];
  if (!v) lastRemote = [];
  showSugg(v, kept);
  if (v) suggTimer = setTimeout(() => suggest(v), 150);
});
q.addEventListener('focus', refreshSugg);
q.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); goAi(q.value); return; }
  const items = [...suggBox.querySelectorAll('li')];
  if (e.key === 'Escape') { hideSugg(); return; }
  if (e.key === 'ArrowDown' && !suggBox.classList.contains('open')) { refreshSugg(); return; }
  if (!items.length || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
  e.preventDefault();
  active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  items.forEach((li, i) => li.classList.toggle('active', i === active));
  q.value = items[active].querySelector('span').textContent;
});
q.addEventListener('blur', () => setTimeout(hideSugg, 100));

$('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); go(q.value); });

// Image button: with text in the box, the selected engine's image results for it;
// with an empty box, the engine's visual (reverse image) search page where it has one.
$('#image').addEventListener('click', () => {
  const e = ENGINES[settings.engine];
  const t = q.value.trim();
  navigate(t ? e.images.replace('%s', encodeURIComponent(t)) : e.visual);
});

// Focus button: hides everything, lightens the wallpaper; the search bar stays where it is.
$('#focusBtn').addEventListener('click', () => {
  const on = document.documentElement.classList.toggle('focus');
  const btn = $('#focusBtn');
  btn.setAttribute('aria-pressed', String(on));
  btn.title = btn.ariaLabel = on ? 'Show everything' : 'Hide everything';
});

// Pins and settings stay visible: pressing one brings the page back first (capture runs before their own handler).
for (const id of ['#pinsBtn', '#settingsBtn']) {
  $(id).addEventListener('click', () => { if (document.documentElement.classList.contains('focus')) $('#focusBtn').click(); }, true);
}

/* ---------------- calendar ---------------- */
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const marks = { holidays: new Map(), events: new Map() };
const holidayYears = new Set();
const EVENTS_KEY = 'newpage.events';
let custom = load(EVENTS_KEY, {});            // { 'YYYY-MM-DD': [{ id, t }] }, kept in this browser
const customFor = (k) => custom[k] || [];
let view = new Date(); view = new Date(view.getFullYear(), view.getMonth(), 1);

const addMark = (map, k, name) => map.set(k, [...(map.get(k) || []), name]);

// ---- country: your own setting wins; otherwise it is detected (IP lookup, cached; time zone as the offline guess)
const TZ_CC = {
  'Africa/Algiers': 'DZ', 'Africa/Cairo': 'EG', 'Africa/Casablanca': 'MA', 'Africa/Tunis': 'TN', 'Africa/Tripoli': 'LY', 'Africa/Lagos': 'NG', 'Africa/Nairobi': 'KE',
  'Africa/Johannesburg': 'ZA', 'Africa/Accra': 'GH', 'Africa/Addis_Ababa': 'ET', 'Africa/Dakar': 'SN', 'Africa/Khartoum': 'SD',
  'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US', 'America/Los_Angeles': 'US', 'America/Phoenix': 'US', 'America/Anchorage': 'US', 'Pacific/Honolulu': 'US',
  'America/Toronto': 'CA', 'America/Vancouver': 'CA', 'America/Edmonton': 'CA', 'America/Halifax': 'CA', 'America/Winnipeg': 'CA', 'America/Mexico_City': 'MX',
  'America/Bogota': 'CO', 'America/Lima': 'PE', 'America/Santiago': 'CL', 'America/Argentina/Buenos_Aires': 'AR', 'America/Sao_Paulo': 'BR', 'America/Caracas': 'VE',
  'America/Panama': 'PA', 'America/Guatemala': 'GT', 'America/Havana': 'CU',
  'Asia/Dubai': 'AE', 'Asia/Riyadh': 'SA', 'Asia/Qatar': 'QA', 'Asia/Kuwait': 'KW', 'Asia/Baghdad': 'IQ', 'Asia/Tehran': 'IR', 'Asia/Jerusalem': 'IL', 'Asia/Beirut': 'LB',
  'Asia/Amman': 'JO', 'Asia/Karachi': 'PK', 'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN', 'Asia/Dhaka': 'BD', 'Asia/Colombo': 'LK', 'Asia/Kathmandu': 'NP', 'Asia/Bangkok': 'TH',
  'Asia/Ho_Chi_Minh': 'VN', 'Asia/Jakarta': 'ID', 'Asia/Kuala_Lumpur': 'MY', 'Asia/Singapore': 'SG', 'Asia/Manila': 'PH', 'Asia/Hong_Kong': 'HK', 'Asia/Shanghai': 'CN',
  'Asia/Taipei': 'TW', 'Asia/Seoul': 'KR', 'Asia/Tokyo': 'JP', 'Asia/Almaty': 'KZ', 'Asia/Tashkent': 'UZ', 'Asia/Baku': 'AZ', 'Asia/Tbilisi': 'GE', 'Asia/Yerevan': 'AM', 'Asia/Kabul': 'AF',
  'Europe/London': 'GB', 'Europe/Dublin': 'IE', 'Europe/Lisbon': 'PT', 'Europe/Madrid': 'ES', 'Europe/Paris': 'FR', 'Europe/Brussels': 'BE', 'Europe/Amsterdam': 'NL', 'Europe/Luxembourg': 'LU',
  'Europe/Berlin': 'DE', 'Europe/Zurich': 'CH', 'Europe/Vienna': 'AT', 'Europe/Rome': 'IT', 'Europe/Malta': 'MT', 'Europe/Prague': 'CZ', 'Europe/Warsaw': 'PL', 'Europe/Budapest': 'HU',
  'Europe/Bucharest': 'RO', 'Europe/Sofia': 'BG', 'Europe/Athens': 'GR', 'Europe/Istanbul': 'TR', 'Europe/Kiev': 'UA', 'Europe/Kyiv': 'UA', 'Europe/Moscow': 'RU', 'Europe/Minsk': 'BY',
  'Europe/Stockholm': 'SE', 'Europe/Oslo': 'NO', 'Europe/Copenhagen': 'DK', 'Europe/Helsinki': 'FI', 'Europe/Belgrade': 'RS', 'Europe/Zagreb': 'HR', 'Europe/Ljubljana': 'SI',
  'Europe/Bratislava': 'SK', 'Europe/Vilnius': 'LT', 'Europe/Riga': 'LV', 'Europe/Tallinn': 'EE',
  'Australia/Sydney': 'AU', 'Australia/Melbourne': 'AU', 'Australia/Brisbane': 'AU', 'Australia/Perth': 'AU', 'Australia/Adelaide': 'AU', 'Pacific/Auckland': 'NZ',
};
const tzCountry = () => { try { return TZ_CC[Intl.DateTimeFormat().resolvedOptions().timeZone] || ''; } catch { return ''; } };
const localeCountry = () => { try { return new Intl.Locale(navigator.language).region || ''; } catch { return ''; } };
const geo = load('newpage.geo', null);
let detectedCC = (geo && geo.cc) || tzCountry();
const countryCode = () => (settings.country || '').toUpperCase() || detectedCC || localeCountry() || 'US';

const IP_LOOKUPS = [
  async () => JSON.parse(await fetchText('https://api.country.is/')).country,
  async () => (await fetchText('https://ipapi.co/country/')).trim(),
  async () => JSON.parse(await fetchText('https://ipwho.is/')).country_code,
];
let detecting = null;
function detectCountry() {
  if (settings.country) return Promise.resolve();
  if (geo && geo.cc && geo.src === 'ip' && Date.now() - geo.t < 7 * 864e5) return Promise.resolve();
  return (detecting ||= (async () => {
    let cc = '';
    for (const look of IP_LOOKUPS) {
      try { cc = String(await look() || '').trim().toUpperCase(); } catch { /* try the next service */ }
      if (/^[A-Z]{2}$/.test(cc)) break;
      cc = '';
    }
    if (cc) { detectedCC = cc; save('newpage.geo', { t: Date.now(), cc, src: 'ip' }); }
    else if (!geo || Date.now() - geo.t > 36e5) save('newpage.geo', { t: Date.now(), cc: tzCountry(), src: 'tz' });
  })().finally(() => { detecting = null; }));
}
// holidays are per country: forget the ones of the previous country
function resetHolidays() { marks.holidays.clear(); holidayYears.clear(); }

async function loadHolidays(year) {
  const cc = countryCode();
  const id = cc + year;
  if (holidayYears.has(id)) return;
  holidayYears.add(id);
  try {
    const list = JSON.parse(await fetchText(`https://date.nager.at/api/v3/PublicHolidays/${year}/${cc}`));
    for (const h of list) addMark(marks.holidays, h.date, h.localName || h.name);
    renderCalendar();
    updateToday();
  } catch { holidayYears.delete(id); }
}

function icsDate(v) {
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
  if (!m) return null;
  if (m[7]) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]));
    return dayKey(d.getFullYear(), d.getMonth(), d.getDate());
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

// Limitation: recurring events (RRULE) and multi-day spans only show on their first day.
function parseIcs(text) {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out = [];
  let ev = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') ev = {};
    else if (line === 'END:VEVENT') { if (ev && ev.start && ev.summary) out.push(ev); ev = null; }
    else if (ev) {
      const i = line.indexOf(':');
      if (i < 0) continue;
      const name = line.slice(0, i).split(';')[0];
      const val = line.slice(i + 1);
      if (name === 'DTSTART') ev.start = icsDate(val);
      else if (name === 'SUMMARY') ev.summary = val.replace(/\\,/g, ',').replace(/\\n/g, ' ');
    }
  }
  return out;
}

async function loadGcal() {
  marks.events.clear();
  if (settings.gcal) {
    try {
      for (const e of parseIcs(await fetchText(settings.gcal))) addMark(marks.events, e.start, e.summary);
    } catch { toast('Couldn’t load Google Calendar. Check the iCal address in settings.'); }
  }
  renderCalendar();
  updateToday();
}

function renderCalendar() {
  const cal = $('#cal');
  const y = view.getFullYear(), m = view.getMonth();
  const today = new Date();
  const todayKey = dayKey(today.getFullYear(), today.getMonth(), today.getDate());

  const head = document.createElement('div');
  head.className = 'cal-head';
  const prev = Object.assign(document.createElement('button'), { textContent: '‹', ariaLabel: 'Previous month' });
  const next = Object.assign(document.createElement('button'), { textContent: '›', ariaLabel: 'Next month' });
  const title = document.createElement('strong');
  title.textContent = view.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  prev.onclick = () => { view = new Date(y, m - 1, 1); loadHolidays(view.getFullYear()); renderCalendar(); };
  next.onclick = () => { view = new Date(y, m + 1, 1); loadHolidays(view.getFullYear()); renderCalendar(); };
  head.append(prev, title, next);

  const grid = document.createElement('div');
  grid.className = 'cal-grid';
  const first = new Date(y, m, 1);
  const weekStart = 0; // 0 = Sunday, 1 = Monday
  for (let i = 0; i < 7; i++) {
    const d = new Date(2024, 0, 7 + weekStart + i); // 2024-01-07 is a Sunday
    const el = document.createElement('div');
    el.className = 'dow';
    el.textContent = d.toLocaleDateString(undefined, { weekday: 'narrow' });
    grid.append(el);
  }
  const offset = (first.getDay() - weekStart + 7) % 7;
  const weeks = Math.ceil((offset + new Date(y, m + 1, 0).getDate()) / 7);
  grid.style.gridTemplateRows = `auto repeat(${weeks}, minmax(26px, 1fr))`;
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(y, m, 1 - offset + i);
    const k = dayKey(d.getFullYear(), d.getMonth(), d.getDate());
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'day';
    el.textContent = d.getDate();
    el.setAttribute('aria-label', d.toLocaleDateString(undefined, { dateStyle: 'full' }));
    if (d.getMonth() !== m) el.classList.add('other');
    if (k === todayKey) el.classList.add('today');

    const mine = customFor(k);
    const names = [...(marks.holidays.get(k) || []), ...(marks.events.get(k) || []), ...mine.map((e) => e.t)];
    // a ring around the number per kind of event: Google Calendar red, your own blue, holidays green
    const rings = [];
    if (marks.events.has(k)) rings.push('var(--gcal)');
    if (mine.length) rings.push('var(--custom)');
    if (marks.holidays.has(k)) rings.push('var(--holiday)');
    if (rings.length) {
      el.style.boxShadow = rings.map((c, j) => (j === 0 ? `inset 0 0 0 2px ${c}` : `0 0 0 ${j * 2}px ${c}`)).join(', ');
    }
    if (names.length) el.title = names.join('\n');
    el.addEventListener('click', () => openDay(k, d));
    grid.append(el);
  }

  const legend = document.createElement('div');
  legend.className = 'cal-legend';
  const dot = (color, label) => {
    const s = document.createElement('span');
    const i = document.createElement('i');
    i.style.borderColor = color;
    s.append(i, label);
    return s;
  };
  legend.append(dot('var(--holiday)', 'Holidays'), dot('var(--gcal)', 'Google Calendar'), dot('var(--custom)', 'My events'));

  cal.replaceChildren(head, grid, legend, todayBox);
}


/* ---------------- today's events, at the bottom of the calendar card ---------------- */
const todayBox = Object.assign(document.createElement('div'), { className: 'today-strip' });
todayBox.setAttribute('aria-label', "Today's events");
const EMOJI_RE = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic}|\p{Emoji_Modifier})*)\s*(.*)$/u;
function withIcon(text, fallback) {
  const m = text.match(EMOJI_RE);
  return m && m[2] ? { icon: m[1], name: m[2] } : { icon: fallback, name: text };
}
function eventsOn(k) {
  return [
    ...(marks.holidays.get(k) || []).map((t) => withIcon(t, '🎉')),
    ...(marks.events.get(k) || []).map((t) => withIcon(t, '📅')),
    ...customFor(k).map((e) => ({ ...withIcon(e.t, '📌'), id: e.id })),
  ];
}
function updateToday() {
  const box = todayBox;
  box.replaceChildren();
  for (const ev of eventsOn(todayKey())) {
    const item = document.createElement('span');
    item.className = 't-item';
    const icon = document.createElement('span');
    icon.textContent = ev.icon;
    const name = document.createElement('span');
    name.textContent = ev.name;
    item.append(icon, name);
    box.append(item);
  }
}

/* ---------------- click a day: see and add your own events ---------------- */
const dayDlg = $('#dayDlg');
let openKey = null;

function renderDayList() {
  const ul = $('#dayList');
  ul.replaceChildren();
  for (const ev of eventsOn(openKey)) {
    const li = document.createElement('li');
    const icon = document.createElement('span');
    icon.textContent = ev.icon;
    const name = document.createElement('span');
    name.textContent = ev.name;
    li.append(icon, name);
    if (ev.id) {
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.setAttribute('aria-label', 'Delete event');
      del.addEventListener('click', () => {
        custom[openKey] = customFor(openKey).filter((e) => e.id !== ev.id);
        if (!custom[openKey].length) delete custom[openKey];
        save(EVENTS_KEY, custom);
        renderDayList(); renderCalendar(); updateToday();
      });
      li.append(del);
    }
    ul.append(li);
  }
}
function openDay(k, d) {
  openKey = k;
  $('#dayTitle').textContent = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  $('#dayInput').value = '';
  renderDayList();
  dayDlg.showModal();
  $('#dayInput').focus();
}
$('#dayForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = $('#dayInput').value.trim();
  if (!t || !openKey) return;
  (custom[openKey] ||= []).push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), t });
  save(EVENTS_KEY, custom);
  $('#dayInput').value = '';
  renderDayList(); renderCalendar(); updateToday();
});
$('#dayClose').addEventListener('click', () => dayDlg.close());
dayDlg.addEventListener('click', (e) => { if (e.target === dayDlg) dayDlg.close(); });

/* ---------------- RSS ---------------- */
const grid = $('#grid');

function textOf(el, name) {
  const n = el.getElementsByTagNameNS('*', name)[0];
  return n ? n.textContent.trim() : '';
}

function parseFeed(xml) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const out = [];
  for (const e of doc.querySelectorAll('item, entry')) {
    const title = textOf(e, 'title');
    const linkEl = e.querySelector('link[href]');
    let link = linkEl ? linkEl.getAttribute('href') : textOf(e, 'link');
    const bing = /\/\/(www\.)?bing\.com\/news\/apiclick/i.test(link);
    if (bing) { try { link = new URL(link).searchParams.get('url') || link; } catch { /* keep it */ } }
    // only web links: a javascript: link would run inside this page
    if (!title || !/^https?:\/\//i.test(link)) continue;

    const date = Date.parse(textOf(e, 'pubDate') || textOf(e, 'published') || textOf(e, 'updated') || textOf(e, 'date')) || 0;
    const html = textOf(e, 'encoded') || textOf(e, 'description') || textOf(e, 'summary') || textOf(e, 'content');

    // YouTube: the picture follows from the video id (the feed's first media URL is the player, not a picture)
    const yt = link.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/)|youtu\.be\/)([\w-]{11})/);

    let image = yt ? `https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg` :
      [...e.getElementsByTagNameNS('*', 'content'), ...e.getElementsByTagNameNS('*', 'thumbnail')]
        .map((n) => n.getAttribute('url')).find(Boolean) ||
      [...e.getElementsByTagName('enclosure')]
        .find((n) => /image/.test(n.getAttribute('type') || ''))?.getAttribute('url') ||
      (html.match(/<img[^>]+src=["']([^"']+)["']/i) || [])[1] ||
      (textOf(e, 'Image') && textOf(e, 'Image') + '&w=700') || '';
    if (image) {
      try { image = new URL(image, link).href.replace(/^http:/, 'https:'); } catch { image = ''; }
    }

    const desc = (new DOMParser().parseFromString(html, 'text/html').body.textContent || '')
      .replace(/\s+/g, ' ').trim().slice(0, 220);

    out.push({ title, link, date, image, desc });
  }
  return out;
}

function hueFor(s) {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

/* ---------------- pictures for stories that have none ----------------
   1. the article's own og:image (the most relevant picture there is)
   2. otherwise an image search on the story title (Bing, then DuckDuckGo; both unofficial and may break)
   3. otherwise the gradient stays */
const cleanTitle = (t) => t.replace(/\s+[-–—|·]\s+[^-–—|·]{2,40}$/, '').slice(0, 120);

function ldImage(doc) {
  for (const sc of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const j = JSON.parse(sc.textContent);
      for (const n of Array.isArray(j) ? j : (j['@graph'] || [j])) {
        let im = n && n.image;
        if (Array.isArray(im)) im = im[0];
        if (im && typeof im === 'object') im = im.url;
        if (typeof im === 'string' && im) return im;
      }
    } catch { /* not usable */ }
  }
  return '';
}

async function ogImage(link) {
  // only the first part of the page is needed; the pictures are declared in <head>
  const html = await fetchText(link, { maxBytes: 300000 });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const meta = doc.querySelector('meta[property="og:image"], meta[property="og:image:url"], meta[name="twitter:image"], meta[name="twitter:image:src"]');
  const src = (meta && meta.getAttribute('content')) ||
    (doc.querySelector('link[rel="image_src"]') || {}).href ||
    ldImage(doc);
  return src ? new URL(src, link).href.replace(/^http:/, 'https:') : '';
}

async function bingImage(title) {
  const q = encodeURIComponent(cleanTitle(title));
  const html = await fetchText(`https://www.bing.com/images/search?q=${q}&first=1`, { maxBytes: 600000 });
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const a of doc.querySelectorAll('a.iusc[m]')) {
    try { const m = JSON.parse(a.getAttribute('m')); if (m.turl) return m.turl; } catch { /* skip */ }
  }
  return '';
}

async function ddgImage(title) {
  const q = encodeURIComponent(cleanTitle(title));
  const page = await fetchText(`https://duckduckgo.com/?q=${q}&iax=images&ia=images`);
  const vqd = (page.match(/vqd=["']?([\d-]+)/) || [])[1];
  if (!vqd) return '';
  const json = JSON.parse(await fetchText(`https://duckduckgo.com/i.js?l=us-en&o=json&q=${q}&vqd=${vqd}&f=,,,,,&p=1`));
  const results = json.results || [];
  const hit = results.find((r) => r.width >= 500 && r.thumbnail) || results[0];
  return hit ? hit.thumbnail : '';
}

async function findImage(item) {
  const key = 'newpage.img.' + item.link;
  const c = load(key, null);
  if (c && (c.u || Date.now() - c.t < 3600e3)) return c.u; // retry misses after an hour
  let u = '';
  for (const step of [() => ogImage(item.link), () => bingImage(item.title), () => ddgImage(item.title)]) {
    try { u = await step(); } catch { /* try the next source */ }
    if (u) break;
  }
  save(key, { t: Date.now(), u });
  return u;
}

const imgQueue = [];
let imgActive = 0;
function enqueueImage(item, cover) {
  imgQueue.push({ item, cover });
  setTimeout(pumpImages, 0); // wait until the card has been added to the page
}
function pumpImages() {
  while (imgActive < 4 && imgQueue.length) {
    const { item, cover } = imgQueue.shift();
    if (!cover.isConnected) continue;
    imgActive++;
    findImage(item).then((u) => {
      console.debug('[newpage] picture for', JSON.stringify(item.title.slice(0, 60)), '->', u || 'none found');
      if (!u || !cover.isConnected) return;
      imageUrl(u).then((d) => {
        const img = new Image();
        img.onload = () => { if (cover.isConnected) cover.style.backgroundImage = `url("${d}")`; };
        img.src = d;
      }, () => { /* picture could not be downloaded */ });
    }).finally(() => { imgActive--; pumpImages(); });
  }
}

// pinned stories are kept in their own list, which nothing prunes
const pins = () => load('newpage.pins', []);
const isPinned = (link) => pins().some((p) => p.link === link);
function renderRssCard(item) {
  const card = buildRssCard(item);
  const pin = Object.assign(document.createElement('button'), { type: 'button', className: 'pin', textContent: '📌' });
  const mark = () => {
    const on = isPinned(item.link);
    pin.setAttribute('aria-pressed', on);
    pin.title = on ? 'Unpin' : 'Pin';
    pin.setAttribute('aria-label', pin.title);
  };
  pin.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const { when, ...story } = item;
    save('newpage.pins', isPinned(item.link) ? pins().filter((p) => p.link !== item.link) : [story, ...pins()]);
    mark();
    if ($('#pinsDlg').open) drawPins();
  });
  mark();
  card.append(pin);
  return card;
}
function drawPins() {
  const list = pins();
  $('#pinsList').replaceChildren(...list.map(renderRssCard));
  $('#pinsNone').hidden = list.length > 0;
  // the strip behind the window shows the same state
  for (const c of grid.querySelectorAll('.rss[href]')) c.querySelector('.pin')?.setAttribute('aria-pressed', isPinned(c.getAttribute('href')));
}
function buildRssCard(item) {
  const a = document.createElement('a');
  a.className = 'card rss';
  a.href = item.link;
  const cover = document.createElement('div');
  cover.className = 'cover';
  const lookup = () => { if (settings.findImages) enqueueImage(item, cover); };
  if (item.image) {
    cover.style.backgroundImage = '';
    // a feed picture that is broken or just a tiny icon is replaced by the lookup
    imageUrl(item.image).then((d) => {
      const probe = new Image();
      probe.onload = () => {
        if (probe.naturalWidth && probe.naturalWidth < 200) lookup();
        else if (cover.isConnected) cover.style.backgroundImage = `url("${d}")`;
      };
      probe.onerror = lookup;
      probe.src = d;
    }, lookup);
  } else {
    cover.style.backgroundImage = '';
    lookup();
  }
  const text = document.createElement('div');
  text.className = 'text';
  const h3 = document.createElement('h3');
  h3.textContent = item.title;
  const p = document.createElement('p');
  p.textContent = item.desc;
  text.append(h3, p);
  a.append(cover, text);
  return a;
}

// Cards that stay glide to their new place and new ones fade in, instead of the strip jumping.
function setRssCards(nodes) {
  const cards = () => [...grid.querySelectorAll('.rss')];
  const before = new Map(cards().map((n) => [n, n.getBoundingClientRect()]));
  cards().forEach((n) => n.remove());
  grid.append(...nodes);
  if (grid.style.visibility === 'hidden' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const timing = { duration: 550, easing: 'cubic-bezier(.2, .8, .2, 1)' };
  const moves = nodes.map((n) => [n, before.get(n), n.getBoundingClientRect()]);   // measure all, then animate
  for (const [n, old, now] of moves) {
    if (!old) n.animate([{ opacity: 0, transform: 'scale(.94)' }, { opacity: 1, transform: 'none' }], timing);
    else if (old.x !== now.x || old.y !== now.y) n.animate([{ transform: `translate(${old.x - now.x}px, ${old.y - now.y}px)` }, { transform: 'none' }], timing);
  }
}

// Cards fill the rows top to bottom, then continue to the right; the strip scrolls sideways.
const rowsNow = () => Math.max(1, Number(settings.rows) || 3);
const applyRows = () => document.documentElement.style.setProperty('--rows', String(rowsNow()));
const applyCardW = () => {
  const w = Number(settings.cardW);
  document.documentElement.style.setProperty('--card-w', w > 0 ? `${w}px` : 'clamp(230px, 19vw, 300px)');
};
const colStep = () => (grid.querySelector('.rss')?.getBoundingClientRect().width || 270) + 16;
const firstBatch = () => rowsNow() * (Math.ceil(grid.clientWidth / colStep()) + 2);
let pool = [];
let visible = 0;          // RSS cards currently shown
let feedsReady = false;
let all = [];             // every story read so far, including those not held
let feedsDone = false;    // the first load has finished

function renderRss() {
  setRssCards(pool.slice(0, visible).map(renderRssCard));
}

function showMore() {
  const from = visible;
  visible += rowsNow() * 3;
  grid.append(...pool.slice(from, visible).map(renderRssCard));
}

// More stories are added when the strip gets close to its right end (by hand or by auto-scroll).
function maybeLoadMore() {
  if (!feedsReady || visible >= pool.length) return;
  if (grid.scrollLeft + grid.clientWidth > grid.scrollWidth - 3 * colStep()) showMore();
}
grid.addEventListener('scroll', maybeLoadMore, { passive: true });

// The mouse wheel scrolls the strip sideways. Every `scrollSecs` seconds (setting, 0 = off) it moves on
// by one column, unless the pointer is over it or it was used a few seconds ago.
let lastTouch = 0, hovering = false, lastStep = Date.now();
const touched = () => { lastTouch = Date.now(); };
grid.addEventListener('wheel', (e) => {
  touched();
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); grid.scrollLeft += e.deltaY; }
}, { passive: false });
for (const ev of ['pointerdown', 'touchstart', 'keydown']) grid.addEventListener(ev, touched, { passive: true });
grid.addEventListener('mouseenter', () => { hovering = true; });
grid.addEventListener('mouseleave', () => { hovering = false; touched(); });
const behavior = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
const scrollEvery = () => { const s = Number(settings.scrollSecs); return s > 0 ? Math.max(1, s) * 1000 : 0; };
setInterval(() => {
  const every = scrollEvery();
  if (!every || Date.now() - lastStep < every) return;
  if (!feedsReady || document.hidden || hovering || Date.now() - lastTouch < Math.max(8000, every + 3000)) return;
  lastStep = Date.now();
  const atEnd = grid.scrollLeft + grid.clientWidth >= grid.scrollWidth - 4;
  if (atEnd && visible >= pool.length) { grid.scrollTo({ left: 0, behavior: behavior() }); return; }
  if (atEnd) showMore();
  grid.scrollBy({ left: colStep(), behavior: behavior() });
}, 250);

const FEED_TTL = 5 * 60e3;
const FEED_TIMEOUT = 5000;
const CUSTOM_BOOST = 6 * 3600e3;
async function getFeed(url) {
  const key = 'newpage.feed.' + url;
  const cached = load(key, null);
  if (cached && Date.now() - cached.t < FEED_TTL) return cached.v;
  // a slow feed stops blocking its worker, but if it answers later it is still cached for the next tab
  const request = fetchText(url).then((xml) => {
    const items = parseFeed(xml).sort((a, b) => b.date - a.date).slice(0, settings.bgMinutes ? 100 : 15);
    save(key, { t: Date.now(), v: items });
    return items;
  });
  let timer;
  try {
    return await Promise.race([request, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), FEED_TIMEOUT); })]);
  } catch (e) {
    if (cached) return cached.v; // stale beats nothing
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

let feedSeq = 0;
let feedsStale = false;   // custom feeds changed since the last load

// The feed addresses to load: your custom ones first, then the chosen interests taken in turns (one feed of
// each interest, then the next one of each ...) so that every interest is on the page even above MAX_FEEDS.
function activeFeeds() {
  const cc = countryCode();
  const lists = (settings.interests || []).map((id) => CATALOG.find((c) => c.id === id)).filter(Boolean)
    .map((c) => c.feeds.map((u) => u.replaceAll('{cc}', cc)));
  const urls = new Set(settings.customFeeds);
  for (let i = 0; urls.size < MAX_FEEDS && lists.some((l) => i < l.length); i++) {
    for (const l of lists) { if (i < l.length && urls.size < MAX_FEEDS) urls.add(l[i]); }
  }
  return [...urls];
}

function pruneFeedCache() {
  try {
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith('newpage.feed.') && !k.startsWith('newpage.img.')) continue;
      const c = load(k, null);
      if (!c || Date.now() - c.t > 2 * 864e5) localStorage.removeItem(k);
    }
  } catch { /* storage unavailable */ }
}

const emptyCard = (text) => {
  const empty = document.createElement('div');
  empty.className = 'card rss empty';
  empty.textContent = text;
  setRssCards([empty]);
};

/* ---- the holder: the latest retrieved stories, kept between tabs, newest batch first ---- */
const HOLDER_KEY = 'newpage.holder';
const holdSize = () => settings.backKeep || DEFAULTS.backKeep;
const readHolder = () => ({ items: [], tops: {}, seen: [], ...load(HOLDER_KEY, {}) });
function writeHolder(h) {
  h.items = h.items.slice(0, holdSize());
  h.seen = h.seen.slice(-3000);
  save(HOLDER_KEY, h);
}
// a new batch goes in front, and the same number drops off the far end
function addToHolder(h, batch) {
  const links = new Set(batch.map((i) => i.link));
  h.items = batch.concat(h.items.filter((i) => !links.has(i.link))).slice(0, holdSize());
  h.seen.push(...links);
}
const byNewest = (a, b) => b.when - a.when;
const shuffled = (items) => {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

async function loadFeeds() {
  const seq = ++feedSeq;
  feedsReady = false;
  feedsDone = false;
  all = [];
  feedsStale = false;
  visible = firstBatch();

  if (!(settings.interests || []).length && !settings.customFeeds.length) {
    emptyCard('Pick some interests (Settings → Choose interests) to see stories here.');
    return;
  }
  setRssCards(Array.from({ length: visible }, () => Object.assign(document.createElement('div'), { className: 'card rss skeleton' })));
  grid.style.visibility = 'hidden';   // nothing is shown until the stories are in place

  // "Local news" needs the country: wait a moment for the detection
  if ((settings.interests || []).includes('local')) await Promise.race([detectCountry(), new Promise((r) => setTimeout(r, 2500))]);
  if (seq !== feedSeq) return;

  const urls = activeFeeds();
  const read = new Set();
  pool = [];
  let shown = false, late = false;
  const h = readHolder();
  const active = new Set(urls);
  h.items = h.items.filter((i) => active.has(i.feed));   // drop removed interests
  const first = !h.items.length;
  const seen = new Set(h.seen);
  const tops = { ...h.tops };   // newest date of each feed at the previous visit
  let added = 0;

  // puts what was published since the last visit in front, then fills any free room
  const update = () => {
    const unseen = all.filter((i) => !seen.has(i.link)).sort(byNewest);
    const batch = first ? [] : unseen.filter((i) => !(i.feed in tops) || i.date > tops[i.feed])
      .slice(0, Math.max(0, (settings.backCount || DEFAULTS.backCount) - added));
    added += batch.length;
    addToHolder(h, batch);
    batch.forEach((i) => seen.add(i.link));
    const held = new Set(h.items.map((i) => i.link));
    const fill = all.filter((i) => !held.has(i.link)).sort(byNewest).slice(0, Math.max(0, holdSize() - h.items.length));
    h.items.push(...fill);
    fill.forEach((i) => { h.seen.push(i.link); seen.add(i.link); });
    for (const i of all) h.tops[i.feed] = Math.max(h.tops[i.feed] || 0, i.date);
    writeHolder(h);
    return fill;
  };
  const show = () => {
    if (shown || seq !== feedSeq || (!all.length && !h.items.length)) return;
    shown = true;
    update();
    visible = firstBatch();
    pool = settings.shuffle ? shuffled(h.items) : h.items.slice();
    feedsReady = true;
    renderRss();
    reveal();
  };
  // the cards slide in once, all together
  const reveal = () => {
    grid.style.visibility = '';
    if (settings.intro && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      grid.animate([{ opacity: 0, transform: 'translateX(80px)' }, { opacity: 1, transform: 'none' }], { duration: 700, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    }
  };
  // stored stories only need a moment; the very first visit waits longer for more feeds
  const timer = setTimeout(() => { late = true; show(); }, first ? 3500 : 1200);
  const fallback = setTimeout(() => { if (!shown && seq === feedSeq) reveal(); }, 4000);

  // A date in the future is treated as "now"; stories without a date go last.
  const take = (items, url) => {
    // your own channels and feeds count as a few hours newer, so they rank a bit higher
    const boost = settings.customFeeds.includes(url) ? CUSTOM_BOOST : 0;
    for (const it of items) {
      if (read.has(it.link)) continue;
      read.add(it.link);
      all.push({ ...it, feed: url, when: Math.min(it.date, Date.now()) + boost });
    }
    // first visit only: late stories fill the remaining room, after the cards already shown
    if (shown && first && pool.length < holdSize()) {
      const fill = update();
      const on = pool.length;
      pool.push(...fill);
      if (on < visible) grid.append(...pool.slice(on, visible).map(renderRssCard));
    }
  };

  // what is already stored appears at once; the network then brings it up to date
  for (const u of urls) {
    const c = load('newpage.feed.' + u, null);
    if (c) take(c.v, u);
  }

  backUrls = urls;
  syncBackground();
  const queue = urls.slice();
  const worker = async () => {
    while (queue.length) {
      const u = queue.shift();
      let items = [];
      try { items = await getFeed(u); } catch { /* dead feed: skip */ }
      if (seq !== feedSeq) return;
      take(items, u);
      if (late) show();
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, urls.length) }, worker));
  clearTimeout(timer);
  clearTimeout(fallback);
  if (seq !== feedSeq) return;
  show();
  if (shown) update();   // stories that arrived late are there on the next tab
  feedsDone = true;
  grid.style.visibility = '';
  if (!shown) emptyCard('No stories loaded. Check your connection or the custom feed addresses.');
}

/* ---- "Load more": shown at the far end of the strip ---- */
const moreBtn = $('#moreBtn');
const updateMore = () => {
  const atEnd = grid.scrollLeft > 0 && grid.scrollLeft + grid.clientWidth >= grid.scrollWidth - 4;
  moreBtn.hidden = !(feedsDone && $('#onboard').hidden && visible >= pool.length && atEnd);
};
grid.addEventListener('scroll', updateMore, { passive: true });
setInterval(updateMore, 300);
moreBtn.addEventListener('click', async () => {
  const seq = feedSeq;
  touched();
  moreBtn.disabled = true;
  moreBtn.textContent = 'Loading…';
  const h = readHolder();
  const used = new Set([...h.seen, ...pool.map((i) => i.link)]);
  const want = settings.moreCount || DEFAULTS.moreCount;
  let rest = all.filter((i) => !used.has(i.link));
  if (rest.length < want) {   // not enough left over: ask the feeds again
    const feeds = activeFeeds();
    const results = await Promise.allSettled(feeds.map(getFeed));
    const known = new Set(all.map((i) => i.link));
    results.forEach((r, n) => {
      for (const i of r.value || []) {
        if (known.has(i.link)) continue;
        known.add(i.link);
        const item = { ...i, feed: feeds[n], when: Math.min(i.date, Date.now()) };
        all.push(item);
        if (!used.has(i.link)) rest.push(item);
      }
    });
  }
  moreBtn.disabled = false;
  moreBtn.textContent = 'Load more';
  if (seq !== feedSeq) return;
  if (!rest.length) { toast('No more stories right now.'); return; }
  const next = rest.sort(byNewest).slice(0, want);
  addToHolder(h, next);
  writeHolder(h);
  pool = pool.concat(next);
  visible = pool.length;
  const cards = next.map(renderRssCard);
  grid.append(...cards);
  moreBtn.hidden = true;
  // slide the strip to the left until the first new card is at the start
  const by = cards[0].getBoundingClientRect().left - grid.getBoundingClientRect().left;
  grid.scrollBy({ left: by, behavior: behavior() });
});

/* ---------------- settings ---------------- */

let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(maybeLoadMore, 150); });

function fillSettings() {
  $('#sTheme').value = settings.theme;
  $('#sBg').value = settings.bg;
  $('#sRows').value = String(rowsNow());
  $('#sCountry').value = settings.country;
  $('#sCountry').placeholder = `auto (${countryCode()})`;
  $('#sGcal').value = settings.gcal;
  $('#sFindImg').checked = settings.findImages;
  $('#sBgMode').value = settings.bgMode;
  $('#sBgCount').value = String(bgPerDay() === 1 ? (Number(settings.bgCount) || 8) : bgPerDay());
  $('#sBgCount').disabled = settings.bgMode === 'daily';
  $('#sCardAuto').checked = !(Number(settings.cardW) > 0);
  $('#sCardW').value = String(Number(settings.cardW) > 0 ? settings.cardW : 270);
  $('#sCardW').disabled = $('#sCardAuto').checked;
  $('#sCardWOut').textContent = $('#sCardAuto').checked ? 'automatic' : `${$('#sCardW').value}px`;
  $('#sScroll').value = String(Number(settings.scrollSecs) >= 0 ? settings.scrollSecs : 5);
  $('#sIntro').checked = !!settings.intro;
  $('#sBlur').checked = !!settings.blur;
  $('#sGlassAuto').checked = !(Number(settings.glass) > 0);
  $('#sGlass').value = String(Number(settings.glass) > 0 ? settings.glass : 32);
  $('#sGlass').disabled = $('#sGlassAuto').checked;
  $('#sGlassOut').textContent = $('#sGlassAuto').checked ? 'default' : `${$('#sGlass').value}%`;
  $('#sNewTab').checked = !!settings.newTab;
  $('#sShuffle').checked = !!settings.shuffle;
  for (const [sel, key] of [['#sBack', 'bgMinutes'], ['#sBackCount', 'backCount'], ['#sBackKeep', 'backKeep'], ['#sMore', 'moreCount'], ['#sBackPic', 'backPic']]) $(sel).value = settings[key];
}

// Settings apply as you change them, so Cancel has to put back what was there when the panel opened.
const PANEL_KEYS = ['theme', 'bg', 'bgMode', 'bgCount', 'rows', 'cardW', 'scrollSecs', 'intro', 'blur', 'glass', 'newTab', 'shuffle',
  'findImages', 'country', 'gcal', 'bgMinutes', 'backCount', 'backKeep', 'moreCount', 'backPic'];
let settingsBefore = null;
function revertSettings() {
  if (!settingsBefore) return;
  const changed = PANEL_KEYS.filter((k) => settings[k] !== settingsBefore[k]);
  if (!changed.length) return;
  const any = (...keys) => keys.some((k) => changed.includes(k));
  for (const k of changed) settings[k] = settingsBefore[k];
  persist();
  fillSettings();
  applyTheme(); applyBlur(); applyGlass(); applyRows(); applyCardW();
  if (any('bg', 'bgMode', 'bgCount')) loadBackground();
  if (any('country')) { resetHolidays(); renderCalendar(); loadHolidays(view.getFullYear()); }
  if (any('gcal')) loadGcal();
  if (any('bgMinutes', 'backCount', 'backKeep', 'backPic')) syncBackground();
  if (any('shuffle', 'country')) { grid.scrollLeft = 0; loadFeeds(); }
  else if (any('rows', 'cardW', 'findImages') && feedsReady) { visible = firstBatch(); renderRss(); grid.scrollLeft = 0; }
}

function initSettings() {
  fillSettings();
  $('#sShuffle').addEventListener('change', (e) => { settings.shuffle = e.target.checked; persist(); if (feedsReady) { grid.scrollLeft = 0; loadFeeds(); } });

  $('#settingsBtn').addEventListener('click', () => { if (obEl.hidden) openInterests(false); });

  $('#sFindImg').addEventListener('change', (e) => { settings.findImages = e.target.checked; persist(); if (feedsReady) renderRss(); });
  $('#sNewTab').addEventListener('change', (e) => { settings.newTab = e.target.checked; persist(); });
  $('#sTheme').addEventListener('change', (e) => { settings.theme = e.target.value; persist(); applyTheme(); });
  $('#sRows').addEventListener('change', (e) => {
    settings.rows = Number(e.target.value);
    persist();
    applyRows();
    if (feedsReady) { visible = firstBatch(); renderRss(); grid.scrollLeft = 0; }
  });
  $('#sBg').addEventListener('change', (e) => { settings.bg = e.target.value; persist(); loadBackground(); });
  $('#sBgMode').addEventListener('change', (e) => {
    settings.bgMode = e.target.value;
    $('#sBgCount').disabled = settings.bgMode === 'daily';
    persist();
    loadBackground();
  });
  $('#sBgCount').addEventListener('change', (e) => {
    settings.bgCount = Math.min(20, Math.max(2, Math.round(Number(e.target.value)) || 8));
    e.target.value = String(settings.bgCount);
    persist();
    if (settings.bgMode === 'random') loadBackground();
  });

  const cardWChanged = () => {
    const auto = $('#sCardAuto').checked;
    settings.cardW = auto ? 0 : Number($('#sCardW').value);
    $('#sCardW').disabled = auto;
    $('#sCardWOut').textContent = auto ? 'automatic' : `${$('#sCardW').value}px`;
    persist();
    applyCardW();
    if (feedsReady) { visible = firstBatch(); renderRss(); maybeLoadMore(); }
  };
  $('#sCardAuto').addEventListener('change', cardWChanged);
  $('#sCardW').addEventListener('input', () => { $('#sCardWOut').textContent = `${$('#sCardW').value}px`; });
  $('#sCardW').addEventListener('change', cardWChanged);

  $('#sScroll').addEventListener('change', (e) => {
    const s = Math.min(120, Math.max(0, Math.round(Number(e.target.value)) || 0));
    settings.scrollSecs = s;
    e.target.value = String(s);
    lastStep = Date.now();
    persist();
  });
  $('#sIntro').addEventListener('change', (e) => { settings.intro = e.target.checked; persist(); });

  const glassChanged = () => {
    const auto = $('#sGlassAuto').checked;
    settings.glass = auto ? 0 : Number($('#sGlass').value);
    $('#sGlass').disabled = auto;
    $('#sGlassOut').textContent = auto ? 'default' : `${$('#sGlass').value}%`;
    persist();
    applyGlass();
  };
  $('#sBlur').addEventListener('change', (e) => { settings.blur = e.target.checked; persist(); applyBlur(); });
  $('#sGlassAuto').addEventListener('change', glassChanged);
  $('#sGlass').addEventListener('input', glassChanged);
  $('#sCountry').addEventListener('change', async (e) => {
    settings.country = e.target.value.trim().toUpperCase();
    persist();
    resetHolidays();
    if (!settings.country) await detectCountry();   // empty = detect again
    e.target.placeholder = `auto (${countryCode()})`;
    renderCalendar();
    loadHolidays(view.getFullYear());
    if ((settings.interests || []).includes('local') && feedsReady) loadFeeds();
  });
  $('#sGcal').addEventListener('change', (e) => { settings.gcal = e.target.value.trim(); persist(); loadGcal(); });
}


/* ---------------- to-do list (kept in this browser) ---------------- */
const TODO_KEY = 'newpage.todos';
let todos = load(TODO_KEY, []);   // [{ id, t, done }], newest first
const saveTodos = () => { save(TODO_KEY, todos); renderTodos(); };

function renderTodos() {
  const ul = $('#todoList');
  ul.replaceChildren();
  for (const item of todos) {
    const li = document.createElement('li');
    li.classList.toggle('done', item.done);
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: item.done });
    box.setAttribute('aria-label', 'Done');
    box.addEventListener('change', () => { item.done = box.checked; saveTodos(); });
    const text = document.createElement('span');
    text.textContent = item.t;
    const del = Object.assign(document.createElement('button'), { type: 'button', textContent: '×' });
    del.setAttribute('aria-label', 'Delete task');
    del.addEventListener('click', () => { todos = todos.filter((x) => x.id !== item.id); saveTodos(); });
    li.append(box, text, del);
    ul.append(li);
  }
  $('#todoCount').textContent = todos.length ? `${todos.filter((x) => !x.done).length} left` : '';
  $('#todoClear').hidden = !todos.some((x) => x.done);
}
$('#todoForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = $('#todoInput').value.trim();
  if (!t) return;
  todos.unshift({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), t, done: false });
  $('#todoInput').value = '';
  saveTodos();
});
$('#todoClear').addEventListener('click', () => { todos = todos.filter((x) => !x.done); saveTodos(); });

/* ---------------- quote of the day (same quote all day, works offline) ---------------- */
const QUOTES = [
  ['It does not matter how slowly you go as long as you do not stop.', 'Confucius'],
  ['A journey of a thousand miles begins with a single step.', 'Lao Tzu'],
  ['We are what we repeatedly do. Excellence, then, is not an act, but a habit.', 'Will Durant'],
  ['Well done is better than well said.', 'Benjamin Franklin'],
  ['Energy and persistence conquer all things.', 'Benjamin Franklin'],
  ['Lost time is never found again.', 'Benjamin Franklin'],
  ['If I have seen further, it is by standing on the shoulders of giants.', 'Isaac Newton'],
  ['The best way to predict the future is to invent it.', 'Alan Kay'],
  ['Premature optimization is the root of all evil.', 'Donald Knuth'],
  ['Make it work, make it right, make it fast.', 'Kent Beck'],
  ['Programs must be written for people to read, and only incidentally for machines to execute.', 'Abelson and Sussman'],
  ['Plans are worthless, but planning is everything.', 'Dwight D. Eisenhower'],
  ['Genius is one percent inspiration, ninety-nine percent perspiration.', 'Thomas Edison'],
  ['The impediment to action advances action. What stands in the way becomes the way.', 'Marcus Aurelius'],
  ['Waste no more time arguing about what a good man should be. Be one.', 'Marcus Aurelius'],
  ['We suffer more often in imagination than in reality.', 'Seneca'],
  ['The unexamined life is not worth living.', 'Socrates'],
  ['He who has a why to live can bear almost any how.', 'Friedrich Nietzsche'],
  ['Experience is the name everyone gives to their mistakes.', 'Oscar Wilde'],
  ['The only thing we have to fear is fear itself.', 'Franklin D. Roosevelt'],
  ['I learned that courage was not the absence of fear, but the triumph over it.', 'Nelson Mandela'],
  ['Nothing in life is to be feared, it is only to be understood.', 'Marie Curie'],
  ['Strive not to be a success, but rather to be of value.', 'Albert Einstein'],
  ['The only way to do great work is to love what you do.', 'Steve Jobs'],
  ['To thine own self be true.', 'William Shakespeare'],
  ['Be not afraid of going slowly; be afraid only of standing still.', 'Chinese proverb'],
  ['Fall seven times, stand up eight.', 'Japanese proverb'],
  ['Measure twice, cut once.', 'Proverb'],
  ['A smooth sea never made a skilled sailor.', 'Proverb'],
  ['The best time to plant a tree was twenty years ago. The second best time is now.', 'Proverb'],
];
function showQuote() {
  const d = new Date();
  const n = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
  const [text, by] = QUOTES[n % QUOTES.length];
  $('#quoteText').textContent = text;
  $('#quoteBy').textContent = by;
}

/* ---------------- clock in the search box, and new day ---------------- */
// Shown as the box's placeholder, so it disappears as soon as something is typed.
let today = new Date().toDateString();
function tickClock() {
  if (document.hidden) return;
  const d = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  const date = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  const text = `${time}  ·  ${date}`;
  if (q.placeholder !== text) q.placeholder = text;
  if (d.toDateString() !== today) { today = d.toDateString(); updateToday(); showQuote(); }
}


/* ---------------- interests: the big picker card, and the custom RSS window ---------------- */
const obEl = $('#onboard');
let obPicked = new Set();
let obFirst = false;

// Two panels share one place, one after the other: the old one slides out to the left, a short pause, then the
// new one slides in from the right. (The new one is already laid out but invisible during the pause, so its
// content can load meanwhile.)
const SWAP_OUT_MS = 500, SWAP_GAP_MS = 500, SWAP_IN_MS = 650;
let swapTimers = [];
function swapPanels(out, inn) {
  swapTimers.forEach(clearTimeout);
  swapTimers = [];
  inn.hidden = false;
  inn.classList.remove('slide-in', 'slide-out');
  inn.classList.add('parked');
  out.classList.remove('slide-in', 'parked');
  out.classList.add('slide-out');
  swapTimers.push(setTimeout(() => {
    out.hidden = true;
    out.classList.remove('slide-out');
  }, SWAP_OUT_MS));
  swapTimers.push(setTimeout(() => {
    inn.classList.remove('parked');
    inn.classList.add('slide-in');
  }, SWAP_OUT_MS + SWAP_GAP_MS));
  swapTimers.push(setTimeout(() => inn.classList.remove('slide-in'), SWAP_OUT_MS + SWAP_GAP_MS + SWAP_IN_MS));
}

const YT_PREFIX = 'https://www.youtube.com/feeds/videos.xml?channel_id=';
const isYt = (u) => u.startsWith(YT_PREFIX);
let obTab = 'global';
let obHeading = '';
const TABS = ['global', 'youtube', 'rss', 'visuals', 'advanced'];
const PANES = { global: '#obBody', youtube: '#obYoutube', rss: '#obRss', visuals: '#obVisuals', advanced: '#obAdvanced' };
let feedsBefore = [];
function showTab(tab) {
  obTab = tab;
  obEl.querySelectorAll('.ob-tabs button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === tab));
  for (const t of TABS) $(PANES[t]).hidden = t !== tab;
  const isSettings = tab === 'visuals' || tab === 'advanced';
  $('#obTitle').textContent = tab === 'global' ? obHeading : obEl.querySelector(`[data-tab="${tab}"]`).textContent;
  $('#obSub').hidden = tab !== 'global';
  $('#obNone').hidden = $('#obCount').hidden = isSettings;
  $('#obNext').hidden = tab === TABS.at(-1);
  if (obStart) obMark();
  $('#obAll').hidden = tab !== 'global';
  renderCustomFeeds();
  obUpdate();
}

// "Save changes" appears only after something was edited; the last tab always has a way to finish.
let obStart = '';
// only what can be edited in the card counts, not what the page stores for itself
const obState = () => JSON.stringify([[...obPicked].sort(), settings.customFeeds,
  [...obEl.querySelectorAll('.ob-settings input, .ob-settings select')].map((x) => (x.type === 'checkbox' ? x.checked : x.value))]);
function obMark() {
  const dirty = obState() !== obStart;
  const editing = !$('#obCancel').hidden;
  $('#obDone').textContent = !editing ? 'Show my news' : dirty ? 'Save changes' : 'Show news';
  $('#obDone').hidden = editing && !dirty && obTab !== TABS.at(-1);
}
for (const type of ['change', 'input', 'click']) obEl.addEventListener(type, obMark);

// drop-down lists become rows of one-press choices
function drawChips() {
  for (const sel of obEl.querySelectorAll('.ob-settings select')) {
    const label = sel.closest('label');
    if (label.nextElementSibling?.className === 'chips') label.nextElementSibling.remove();
    const row = Object.assign(document.createElement('div'), { className: 'chips' });
    for (const o of sel.options) {
      const b = Object.assign(document.createElement('button'), { type: 'button', textContent: o.textContent });
      b.setAttribute('aria-pressed', o.value === sel.value);
      b.addEventListener('click', () => {
        sel.value = o.value;
        sel.dispatchEvent(new Event('input', { bubbles: true }));
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        drawChips();
      });
      row.append(b);
    }
    label.after(row);
  }
}

function obUpdate() {
  const n = obPicked.size;
  const count = obTab === 'global' ? n : settings.customFeeds.filter((u) => isYt(u) === (obTab === 'youtube')).length;
  $('#obCount').textContent = count ? `${count} selected` : 'Nothing selected yet';
}
function obSync() {
  obEl.querySelectorAll('.chip input').forEach((b) => { b.checked = obPicked.has(b.value); });
  obUpdate();
}
function buildInterestPicker() {
  const body = $('#obBody');
  for (const g of [...new Set(CATALOG.map((c) => c.group))]) {
    const sec = document.createElement('section');
    sec.className = 'ob-group';
    const h = document.createElement('h3');
    h.textContent = g;
    const wrap = document.createElement('div');
    wrap.className = 'ob-chips';
    for (const c of CATALOG.filter((x) => x.group === g)) {
      const label = document.createElement('label');
      label.className = 'chip';
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: c.id });
      box.addEventListener('change', () => { if (box.checked) obPicked.add(c.id); else obPicked.delete(c.id); obUpdate(); });
      const em = Object.assign(document.createElement('span'), { className: 'em', textContent: c.emoji });
      const nm = Object.assign(document.createElement('span'), { textContent: c.name });
      label.append(box, em, nm);
      wrap.append(label);
    }
    sec.append(h, wrap);
    body.append(sec);
  }
}

function openInterests(first = false, tab = 'global') {
  feedsBefore = [...settings.customFeeds];
  settingsBefore = { ...settings };
  $('#feedMsg').textContent = $('#ytMsg').textContent = '';
  obFirst = first;
  obPicked = new Set(settings.interests || []);
  $('#obTitle').textContent = first ? 'What are you into?' : 'Your interests';
  $('#obSub').textContent = first
    ? 'Tick what you like and your page fills with the latest stories about it. You can change this any time in Settings.'
    : 'Add or remove interests. The news strip updates when you save.';
  $('#obDone').textContent = first ? 'Show my news' : 'Save changes';
  $('#obCancel').hidden = first;
  obSync();
  obHeading = $('#obTitle').textContent;
  showTab(tab);
  drawChips();
  obStart = obState();
  obMark();
  $('#obBody').scrollTop = 0;
  if (obEl.hidden) swapPanels(grid, obEl);
}
function closeInterests(saveIt) {
  if (saveIt) {
    const prev = settings.interests || [];
    const next = [...obPicked];
    const changed = obFirst || next.length !== prev.length || next.some((id) => !prev.includes(id)) || feedsStale;
    settings.interests = next;
    persist();
    swapPanels(obEl, grid);
    if (obFirst) loadBackground();
    if (changed) { grid.scrollLeft = 0; loadFeeds(); }
  } else {
    settings.customFeeds = feedsBefore;   // Cancel also undoes channel and feed changes
    persist();
    feedsStale = false;
    swapPanels(obEl, grid);
    revertSettings();
  }
}
buildInterestPicker();
$('#obAll').addEventListener('click', () => { obPicked = new Set(CATALOG.map((c) => c.id)); obSync(); });
// going forward, the content leaves to the left and the next section comes in from the right
let sliding = false;
async function slideTab(tab) {
  if (sliding || tab === obTab) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { showTab(tab); return; }
  sliding = true;
  const dir = Math.sign(TABS.indexOf(tab) - TABS.indexOf(obTab));
  const at = (x) => ({ transform: `translateX(${x}%)`, opacity: 0 });
  const here = { transform: 'none', opacity: 1 };
  const out = $(PANES[obTab]).animate([here, at(-60 * dir)], { duration: 220, easing: 'ease-in', fill: 'forwards' });
  await out.finished;
  showTab(tab);
  out.cancel();
  $(PANES[tab]).animate([at(60 * dir), here], { duration: 320, easing: 'cubic-bezier(.2, .8, .2, 1)' });
  sliding = false;
}
$('#obNext').addEventListener('click', () => slideTab(TABS[TABS.indexOf(obTab) + 1]));
$('#obNone').addEventListener('click', () => {
  if (obTab === 'global') { obPicked.clear(); obSync(); return; }
  settings.customFeeds = settings.customFeeds.filter((u) => isYt(u) !== (obTab === 'youtube'));
  feedsChanged();
});
obEl.querySelectorAll('.ob-tabs button').forEach((b) => b.addEventListener('click', () => slideTab(b.dataset.tab)));
$('#obDone').addEventListener('click', () => {
  if (!obPicked.size && !settings.customFeeds.length) { toast('Add a news category first.'); return; }
  closeInterests(true);
});
$('#obCancel').addEventListener('click', () => closeInterests(false));

// custom RSS and YouTube channels, both kept in settings.customFeeds
let lastFailed = '';
function feedsChanged() {
  persist();
  feedsStale = true;
  renderCustomFeeds();
  obUpdate();
}
function avatar(name, src) {
  const a = Object.assign(document.createElement('span'), { className: 'avatar', textContent: name.slice(0, 1).toUpperCase() });
  if (src) {
    const img = Object.assign(document.createElement('img'), { src, alt: '' });
    img.addEventListener('error', () => img.remove());
    a.append(img);
  }
  return a;
}
function renderCustomFeeds() {
  $('#feedList').replaceChildren();
  $('#ytMine').replaceChildren();
  for (const u of settings.customFeeds) {
    const name = settings.feedNames?.[u] || u;
    const li = document.createElement('li');
    const span = Object.assign(document.createElement('span'), { className: 'name', textContent: name, title: name });
    const del = Object.assign(document.createElement('button'), { type: 'button', className: 'del', textContent: '×' });
    del.setAttribute('aria-label', 'Remove ' + name);
    del.addEventListener('click', () => {
      settings.customFeeds = settings.customFeeds.filter((x) => x !== u);
      feedsChanged();
      document.querySelectorAll('#ytList button').forEach((b) => b.mark());
    });
    if (isYt(u)) li.append(avatar(name, settings.feedAvatars?.[u]));
    li.append(span, del);
    $(isYt(u) ? '#ytMine' : '#feedList').append(li);
  }
}

/* ---- YouTube channel search: read from the results page, so no API key is needed ---- */
const ytFeed = (id) => YT_PREFIX + id;

async function ytResults(query, filter = '') {
  const html = await fetchText(`https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en${filter}`);
  const m = html.match(/ytInitialData\s*=\s*(\{[\s\S]*?\});\s*<\/script>/);
  if (!m) throw new Error('unexpected page');
  return JSON.parse(m[1]);
}

// Channels that match by name, then the channels behind the matching videos.
async function ytChannels(query) {
  const found = new Map();
  const add = (id, name, why, thumbs) => {
    const src = thumbs?.at(-1)?.url;
    if (id && name && !found.has(id)) found.set(id, { id, name, why, avatar: src?.startsWith('//') ? 'https:' + src : src });
  };
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    const c = node.channelRenderer, v = node.videoRenderer;
    if (c) add(c.channelId, c.title?.simpleText, 'Channel', c.thumbnail?.thumbnails);
    if (v) {
      const owner = v.ownerText?.runs?.[0];
      add(owner?.navigationEndpoint?.browseEndpoint?.browseId, owner?.text, v.title?.runs?.[0]?.text || 'Video',
        v.channelThumbnailSupportedRenderers?.channelThumbnailWithLinkRenderer?.thumbnail?.thumbnails);
    }
    Object.values(node).forEach(walk);
  };
  const pages = await Promise.allSettled([ytResults(query, '&sp=EgIQAg%3D%3D'), ytResults(query)]);
  if (pages.every((p) => p.status === 'rejected')) throw pages[0].reason;
  const [byName, byVideo] = pages.map((p) => p.value);
  walk(byName);
  const named = [...found.values()].slice(0, 5);
  walk(byVideo);
  return [...named, ...[...found.values()].filter((x) => !named.includes(x))].slice(0, 12);
}

// the whole row is the button: pressing it adds the channel
function ytRow(ch) {
  const url = ytFeed(ch.id);
  const btn = Object.assign(document.createElement('button'), { type: 'button' });
  const span = Object.assign(document.createElement('span'), { className: 'name', textContent: `${ch.name} · ${ch.why}`, title: ch.why });
  const state = document.createElement('b');
  btn.mark = () => { btn.disabled = settings.customFeeds.includes(url); state.textContent = btn.disabled ? 'Added' : '+'; };
  btn.addEventListener('click', () => {
    settings.customFeeds = [...settings.customFeeds, url];
    settings.feedNames = { ...settings.feedNames, [url]: ch.name };
    settings.feedAvatars = { ...settings.feedAvatars, [url]: ch.avatar };
    feedsChanged();
    btn.mark();
  });
  btn.mark();
  btn.append(avatar(ch.name, ch.avatar), span, state);
  const li = document.createElement('li');
  li.append(btn);
  return li;
}

let ytSeq = 0;
$('#ytForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const query = $('#ytInput').value.trim();
  if (!query) return;
  const seq = ++ytSeq;
  const msg = $('#ytMsg');
  msg.textContent = 'Searching…';
  $('#ytList').replaceChildren();
  try {
    const list = await ytChannels(query);
    if (seq !== ytSeq) return;
    $('#ytList').append(...list.map(ytRow));
    msg.textContent = list.length ? '' : 'No channels found.';
  } catch {
    if (seq === ytSeq) msg.textContent = 'YouTube search failed.';
  }
});

$('#feedForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#feedMsg');
  let raw = $('#feedInput').value.trim();
  if (!raw) return;
  if (!/^[a-z]+:\/\//i.test(raw)) raw = 'https://' + raw;
  let url;
  try { url = new URL(raw); } catch { msg.textContent = 'That is not a valid address.'; return; }
  if (url.protocol === 'http:') url.protocol = 'https:';   // the browser side only fetches https
  if (url.protocol !== 'https:') { msg.textContent = 'Only web addresses (https) work.'; return; }
  const u = url.href;
  if (settings.customFeeds.includes(u)) { msg.textContent = 'That feed is already in your list.'; return; }
  const btn = $('#feedForm button');
  btn.disabled = true;
  msg.textContent = 'Checking the feed…';
  let ok = false;
  try { ok = (await getFeed(u)).length > 0; } catch { /* not readable */ }
  btn.disabled = false;
  if (!ok && lastFailed !== u) {
    lastFailed = u;
    msg.textContent = 'No stories found there. Press Add again to keep it anyway.';
    return;
  }
  lastFailed = '';
  settings.customFeeds.push(u);
  persist();
  feedsStale = true;
  $('#feedInput').value = '';
  msg.textContent = 'Added.';
  renderCustomFeeds();
  obUpdate();
});

/* ---------------- start ---------------- */
applyTheme();
applyBlur();
applyGlass();
applyRows();
applyCardW();
tickClock();
setInterval(tickClock, 1000);
document.addEventListener('visibilitychange', tickClock);
fillEngines();
fillAis();
initSettings();
renderCalendar();
loadBackground();
detectCountry().then(() => { resetHolidays(); renderCalendar(); loadHolidays(view.getFullYear()); $('#sCountry').placeholder = `auto (${countryCode()})`; });
loadGcal();
updateToday();
renderTodos();
showQuote();
pruneFeedCache();
if (Array.isArray(settings.interests)) {
  loadFeeds();
} else {
  // first time: one big card to pick interests before any news card is shown
  grid.hidden = true;
  obEl.hidden = false;
  openInterests(true);
}

// the default held was 100, then 99: move a saved one to 60, once
if (!settings.keep60) {
  if (settings.backKeep === 100 || settings.backKeep === 99) settings.backKeep = DEFAULTS.backKeep;
  settings.keep60 = true;
  persist();
}

// blur is now on by default: switch it on once for settings saved earlier
if (!settings.blurDefaulted) {
  Object.assign(settings, { blur: true, blurDefaulted: true });
  persist();
  applyBlur();
}

/* ---- background retrieval settings ---- */
var backUrls;
function syncBackground() {
  if (backUrls) configureBackground({ minutes: settings.bgMinutes, count: settings.backCount, keep: settings.backKeep, picKB: settings.backPic, urls: backUrls });
}
for (const [id, key, fallback] of [['#sBack', 'bgMinutes'], ['#sBackCount', 'backCount'], ['#sBackKeep', 'backKeep'], ['#sMore', 'moreCount'], ['#sBackPic', 'backPic']]) {
  const el = $(id);
  el.value = settings[key];
  el.addEventListener('change', () => {
    // an empty box goes back to the default; 0 is kept (it switches the refresh off)
    settings[key] = el.value === '' ? DEFAULTS[key] : Number(el.value);
    el.value = settings[key];
    persist();
    syncBackground();
  });
}

$('#pinsBtn').addEventListener('click', () => { drawPins(); $('#pinsDlg').showModal(); });
$('#pinsClose').addEventListener('click', () => $('#pinsDlg').close());
