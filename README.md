<p align="center"><img src="public/icon.svg" width="112" alt="Programmsymbol von AUTEVICO Mediaverse Feeds"></p>

<h1 align="center">AUTEVICO Mediaverse Feeds</h1>

<p align="center">App für <strong>Windows, macOS, Linux, Android und iOS/iPadOS</strong>: ein gemeinsamer Client für <strong>Bluesky</strong>, <strong>Spark</strong> und <strong>Skylight</strong> (AT Protocol), <strong>Mastodon</strong>, <strong>Pixelfed</strong>, <strong>Misskey</strong>, <strong>Lemmy</strong>, <strong>PieFed</strong>, <strong>PeerTube</strong> und weitere <strong>ActivityPub</strong>-Server, <strong>Nostr</strong> – plus <strong>RSS-, Atom- und JSON-Feeds</strong>. Alles in einem Programm, auf Wunsch in einem einzigen Feed.</p>

## Installation

AUTEVICO Mediaverse Feeds ist ein eigenständiges Programm – kein Browser, kein Server nötig. Die aktuelle Version gibt es unter **[Releases](https://github.com/Chrisski333/Feeds/releases/latest)**.

| System | Datei | |
| --- | --- | --- |
| **Windows 10/11** | `…-Windows-x64-Setup.exe` | Installer für Intel/AMD (Sprachauswahl, für alle Nutzer oder nur für dich, Startmenü-Verknüpfung, automatische Updates) |
| | `…-Windows-arm64-Setup.exe` | Installer für ARM-Geräte (z. B. Snapdragon) |
| | `…-Windows-x64-Portable.zip` | ohne Installation: entpacken und starten |
| **macOS 12 oder neuer** | `…-macOS.dmg` | für Apple Silicon und Intel |
| **Linux** | `…-Linux-x86_64.AppImage` | alle Distributionen: ausführbar machen und starten (aktualisiert sich selbst) |
| | `…-Linux-amd64.deb` | Debian, Ubuntu, Linux Mint …: `sudo apt install ./AUTEVICO-Mediaverse-Feeds-…-Linux-amd64.deb` |
| | `…-Linux-x86_64.rpm` | Fedora: `sudo dnf install ./AUTEVICO-Mediaverse-Feeds-…rpm` · openSUSE: `sudo zypper install ./AUTEVICO-Mediaverse-Feeds-…rpm` |
| | `…-Linux-x86_64.pkg.tar.zst` | Arch Linux, CachyOS, Manjaro, EndeavourOS: `sudo pacman -U AUTEVICO-Mediaverse-Feeds-…pkg.tar.zst` |
| | `…-Linux-aarch64…` / `…-Linux-arm64.deb` | dieselben Formate für ARM-Rechner (z. B. Raspberry Pi 5) |
| **Android 16 oder neuer** | `…-Android.apk` | direkt installieren (Installation aus dieser Quelle einmalig erlauben) |
| **iOS/iPadOS 26 oder neuer** | `…-iOS.ipa` | vorerst nur per Sideloading, z. B. mit [AltStore](https://altstore.io) oder Sideloadly |

Die Pakete werden automatisch von GitHub Actions gebaut (Workflow „Build“). Jeder Stand auf `main` erscheint als Release `v<Version>` (Version aus `package.json`, danach fortlaufend 2.0.1, 2.0.2 …); daraus holen sich die Desktop-Versionen ihre automatischen Updates, die Handy-Versionen weisen auf neue Versionen hin. Aufbewahrt werden nur die aktuelle Version und die unmittelbare Vorversion – ältere Releases und Builds löscht der Workflow automatisch. Die Veröffentlichung im App Store und bei Google Play ist für später geplant.

> Die Builds sind nicht mit einem kostenpflichtigen Zertifikat signiert (macOS: Ad-hoc-Signatur). Deshalb warnt das System beim ersten Start:
> - **Windows:** „Der Computer wurde durch Windows geschützt“ → *Weitere Informationen → Trotzdem ausführen*.
> - **macOS:** AUTEVICO Mediaverse Feeds aus der DMG in „Programme“ ziehen und einmal öffnen. Erscheint „kann nicht geöffnet werden“, unter *Systemeinstellungen → Datenschutz & Sicherheit* ganz unten auf **„Trotzdem öffnen“** klicken. Alternativ im Terminal: `xattr -cr "/Applications/AUTEVICO Mediaverse Feeds.app"`
> - **Android:** Beim Öffnen der APK fragt Android, ob der Browser bzw. die Dateien-App Apps installieren darf – einmal erlauben.
> - **iOS/iPadOS:** Mit einer kostenlosen Apple-ID signierte Apps laufen 7 Tage und müssen dann über AltStore/Sideloadly erneuert werden. Unter *Einstellungen → Datenschutz & Sicherheit* muss der **Entwicklermodus** aktiv sein.
>
> **Startet nicht?** Das Programm lässt nur eine Instanz zu und holt bei einem erneuten Start das vorhandene Fenster nach vorn – also zuerst prüfen, ob es schon läuft. Das Protokoll öffnet sich im Programm über *Hilfe → Protokolldatei anzeigen*; es liegt unter macOS in `~/Library/Logs/de.autevico.mediaversefeeds/main.log`, unter Windows in `%LOCALAPPDATA%\de.autevico.mediaversefeeds\logs\main.log`, unter Linux in `~/.local/share/de.autevico.mediaversefeeds/logs/main.log`. Unter Linux braucht die Wiedergabe von Videos die GStreamer-Pakete (`gstreamer1.0-plugins-good`, `-bad`, `gstreamer1.0-libav` bzw. `gst-plugins-good`, `gst-plugins-bad`, `gst-libav`); das AppImage bringt sie mit.

---

## Funktionen

### Konten & Netzwerke
- **Beliebig viele Konten je Netzwerk** – z. B. zwei Bluesky-, drei Mastodon- und ein Pixelfed-Konto gleichzeitig.
- **Bluesky / AT Protocol**: Anmeldung per App-Passwort (inkl. 2FA-Code), automatische PDS-Erkennung, eigene PDS möglich.
  - **Verifizierungshäkchen** für verifizierte Konten und Verifizierungsstellen (z. B. Medienhäuser) an Namen in Beiträgen, Profilen und Mitteilungen.
  - **Starterpacks**: im Profil ansehen, allen Konten mit einem Klick folgen (die Feeds werden mitgespeichert), eigene Starterpacks mit bis zu 150 Konten und drei Feeds anlegen, bearbeiten und löschen.
  - **Moderationslisten**: Listen anderer abonnieren, um alle Konten darauf stummzuschalten oder zu blockieren, eigene Moderationslisten anlegen.
  - **Antwort- und Zitier-Einstellungen nachträglich ändern** (alle, niemand, Erwähnte, Gefolgte, Follower, Listen; Zitieren erlauben) und **Antworten unter eigenen Beiträgen ausblenden** – ausgeblendete Antworten erscheinen eingeklappt am Ende des Threads.
- **Spark** (Fotos & Kurzvideos, eigene `so.sprk.*`-Lexika über den Spark-AppView, Feeds speichern) – Anmeldung wie bei Bluesky mit Handle und App-Passwort.
- **Skylight** (Kurzvideos): Skylight hat keine eigene Server-Schnittstelle, sondern speichert Videos als Bluesky-Beiträge. AUTEVICO Mediaverse Feeds übernimmt die Feeds der Skylight-App – „Für dich“ (Skylight-Feed `en-vids`), „Folge ich“, „Stories“ (Videos der letzten 24 Stunden), „Entdecken“, „Live“ (Stream.place), Hashtags – jeweils nur mit Videos (ohne GIFs), dazu ein Video-Raster im Profil, „Mehr/Weniger davon“ für Feeds und die Skylight-Auffindbarkeit eigener Feeds.
- **Mastodon, Pixelfed, Akkoma, Pleroma, GoToSocial, Friendica, Sharkey, Iceshrimp, Hometown, glitch-soc** über die Mastodon-kompatible API: Anmeldung per OAuth (mit PKCE) oder Zugriffstoken. Die Server-Software und ihre Limits (Zeichen, Anhänge, Umfragen, Übersetzung, Zitate) werden automatisch erkannt und bei jedem Start aktualisiert.
- **Mastodon 5.0** wird vollständig unterstützt:
  - **Collections** (ab 4.6): Sammlungen empfohlener Konten im Profil ansehen, eigene anlegen, bearbeiten und löschen, Konten aufnehmen (nur mit deren Zustimmung) und die eigene Aufnahme zurückziehen; verlinkte Collections erscheinen als Karte im Beitrag, Mitteilungen „… hat dich in eine Collection aufgenommen“.
  - **Neue Profilbearbeitung** (`/api/v1/profile`): Zusatzfelder, Beschreibungen für Profilbild und Banner, Folgeanfragen, Bot-Kennzeichnung, Auffindbarkeit, Durchsuchbarkeit.
  - **Serverseitige Filter der Startseite**: Blendet ein kombinierter Feed Antworten oder Boosts aus, filtert schon der Server.
  - **Konto anlegen aus der App** über die neue OAuth-Registrierung (sofern der Server sie anbietet); die Anmeldung erzwingt die Kontoauswahl.
  - **Geplante Beiträge verwalten**: Zeitpunkt ändern oder zurückziehen.
  - **Mitteilungsanfragen**: gefilterte Mitteilungen von Fremden ansehen, annehmen oder verwerfen; Hinweis über den Mitteilungen und Einstellungen, wessen Mitteilungen angenommen, gefiltert oder ignoriert werden.
  - **Ganze Server blockieren** (serverseitig) oder **stummschalten** (nur in AUTEVICO Mediaverse Feeds, für alle Fediverse-Konten) – über das Menü an Beiträgen und Profilen oder unter „Moderation → Server“.
  - **Ersatztexte für neue Mitteilungsarten**, die AUTEVICO Mediaverse Feeds noch nicht kennt, Hinweise auf unbestätigte Handles, Einstellung „Inhaltswarnung standardmäßig an“, Konten, die noch auf Freischaltung warten, und Anmeldefehler mit HTTP 422.
- **Misskey** (und CherryPick u. a.) über die native Misskey-API: Anmeldung per MiAuth; MFM-Formatierung, Renotes und Zitate, Reaktionen (als Likes gezählt), Kanäle, Antennen, Listen, Favoriten, Chats.
- **Lemmy und PieFed**: Anmeldung mit Benutzername und Passwort (inkl. 2FA); Beiträge mit Titel in Communities, verschachtelte Kommentare, **Up- und Downvotes**, Communities suchen, öffnen und abonnieren, Gespeichertes, private Nachrichten. **Moderation** eigener Communities: Beiträge und Kommentare entfernen/wiederherstellen, sperren, anheften, Personen verbannen und **Meldungen** bearbeiten.
- **PeerTube**: Anmeldung mit Benutzername und Passwort; Abo-Videos, lokale/alle/angesagte Videos und Livestreams, Wiedergabe in der App (HLS) **mit Untertiteln und Weiterschauen an der letzten Stelle** (der Fortschritt wird wie im PeerTube-Player gemeldet und landet im Verlauf), Kommentare, Bewertungen (👍/👎), „Später ansehen“ als Lesezeichen, **Playlists** (unter Listen; Videos über das Beitragsmenü hinzufügen oder entfernen, neue private Playlists anlegen), Kanäle abonnieren, Follower des eigenen Kontos und der eigenen Kanäle, stummgeschaltete Konten und **Server**, **Video-Upload** (fortsetzbar in Stücken, Kanalwahl, Hashtags werden zu Tags), **Videos bearbeiten**, **geplante Veröffentlichung** (Liste unter „Geplante Beiträge“), weitere Mitteilungen (z. B. „Video veröffentlicht“, neuer Livestream) und **Livestreams starten** (Server-URL und Streamschlüssel für OBS & Co.).
- **Nostr**: Anmeldung mit dem privaten Schlüssel (`nsec`, auch passwortgeschützt als `ncryptsec` nach NIP-49) oder nur lesend mit dem öffentlichen (`npub`); auf Wunsch erzeugt die App einen neuen Schlüssel. **Alternativ über eine Signier-App (NIP-46, „Bunker“)** wie Amber oder nsec.app, per `bunker://`-Link, NIP-05-Adresse oder QR-Code (`nostrconnect://`): Dann bleibt der private Schlüssel in der Signier-App, und die App lässt jede Signatur und Verschlüsselung dort ausführen. Sonst bleibt der Schlüssel auf dem Gerät, Beiträge werden in der App signiert und direkt an die eigenen Relays geschickt (veröffentlichte Relay-Liste nach NIP-65 wird übernommen). Startseite der gefolgten Personen, globaler Feed, Feeds für gefolgte Hashtags und für Artikel, Threads (NIP-10), Reposts und Zitate, Reaktionen als Likes, **Bild-Beiträge (NIP-68), Videos (NIP-71) und lange Artikel (NIP-23)**, **Umfragen erstellen und abstimmen (NIP-88)**, Lesezeichen, angepinnte Beiträge, Folgen-Sets als Listen, Hashtags folgen, Stummschalten von Personen, **Wörtern, Hashtags und Unterhaltungen** (NIP-51), Melden, Trends und Vorschläge, **Zaps senden** (Rechnung wird an die eigene Lightning-Wallet übergeben) und empfangene Zaps in den Mitteilungen, Suche über Such-Relays (NIP-50), NIP-05-Adresse, Website und Lightning-Adresse im Profil sowie verschlüsselte **Direktnachrichten nach NIP-17**; ältere Nachrichten nach NIP-04 werden gelesen und im selben Verfahren beantwortet. Bilder und Videos werden auf einen Blossom-Server hochgeladen.
- Beim Eintragen eines Servers erkennt die App die Software und wechselt bei Bedarf automatisch zum passenden Anmeldeweg.
- Jedes Konto bekommt eine **Farbe**, die seine Beiträge im gemeinsamen Feed markiert.

### Gemeinsamer Feed („Mixe“)
- **„Alles“**: Startseiten aller Konten + alle RSS-Feeds in **einem chronologischen Feed**.
- **Eigene Kombinationen**: beliebige Auswahl aus Konto-Feeds (Startseite, Lokal, Föderiert, Listen, Bluesky-Custom-Feeds, gefolgte Hashtags, Lesezeichen …) und RSS-Feeds; Filter für Reposts, Antworten und „nur Medien“.
- **Einzelne Konten** als eigene Tabs – wie die Feed-Tabs bei Bluesky. Die Reihenfolge der Tabs auf der Startseite und der Konten in der Seitenleiste lässt sich per **Drag-and-Drop** ändern.
- Korrekte Sortierung über Seitengrenzen hinweg (K-Wege-Merge), **Duplikate** über mehrere Konten werden zusammengefasst, Fehler einzelner Quellen blockieren den Rest nicht, Hinweis auf **neue Beiträge**.

### Lesen & Interagieren
- Threads mit Verbindungslinien, Likes/Favoriten, Reposts/Boosts, **Zitate**, Lesezeichen, Antworten, Teilen, Löschen, Bearbeiten (Mastodon), Anpinnen, Unterhaltungen stummschalten, Übersetzen, Melden.
- „Mit anderem Konto öffnen“: einen Beitrag oder ein Profil mit einem anderen eigenen Konto ansehen und darauf reagieren.
- **Lesestand**: Startseite und Feeds merken sich, bis wohin du gelesen hast („7 neue Beiträge seit deinem letzten Besuch“, Markierung „Bis hierhin gelesen“, „Zum Lesestand“); bei Mastodon wird der Stand mit dem Server abgeglichen.
- **Startseite neu laden**: Ein erneuter Klick auf „Startseite“ (oder die Taste „.“) lädt neue Beiträge und springt nach oben.
- **Antworten mit Kontext**: Über einer Antwort steht – mit einer Linie verbunden – der Beitrag, auf den sie sich bezieht, bei längeren Threads auch der Anfang mit „Thread ansehen“. Threads, die eine Person fortsetzt, sind nummeriert („2/5“). Beiträge, die so schon als Kontext erscheinen, werden nicht noch einmal einzeln gezeigt.
- **Inhaltswarnungen** (Mastodon) und **Labels** (Bluesky) mit verschleierten Medien, Mastodon-Filter (ausblenden/warnen), Custom-Emojis, Umfragen mit Abstimmung.
- Profile mit Banner, Feldern (inkl. verifizierter Links), Follower-Listen, Folgen/Entfolgen, Folgeanfragen, Stummschalten, Blockieren, Benachrichtigung bei neuen Beiträgen, Listen verwalten, **Profil bearbeiten**. Pixelfed-Profile als **Fotoraster**. Pixelfed-**Stories** (ansehen, beantworten, eigene veröffentlichen und löschen) über dem Feed und Pixelfed-**Sammlungen** (ansehen, anlegen, bearbeiten, Beiträge hinzufügen und entfernen).
- **Moderation & Filter** je Konto: stummgeschaltete und blockierte Konten und Server, abonnierte Moderationslisten, **Mastodon-Filter** anlegen und bearbeiten, **stummgeschaltete Wörter** und **Labeler-Abos** bei Bluesky (inkl. Einstellung je Label) – sie werden auch in AUTEVICO Mediaverse Feeds angewendet.
- **Mitteilungen** aller Konten in einer Liste (gruppiert wie bei Bluesky), Filter „Erwähnungen“, Ungelesen-Zähler.
- **Direktnachrichten**: Bluesky-Chats, Fediverse-Unterhaltungen, Misskey-Chats, private Nachrichten bei Lemmy/PieFed und verschlüsselte Nostr-Nachrichten (PeerTube und Spark kennen keine Direktnachrichten).
- **Suche über alle Konten gleichzeitig** oder ein einzelnes Konto (Beiträge, Personen, Hashtags, Bluesky-/Spark-Feeds, Lemmy-Communities, URLs auflösen), **Entdecken** (Trends, Vorschläge, beliebte Feeds), Hashtag-Seiten mit Folgen.

### Medien direkt in der App
- Bilder mit **Lightbox** (Wischen, Pfeiltasten, Zoom, Alternativtexte).
- **Videos** inkl. Bluesky-HLS-Streams (hls.js), Autoplay stumm im sichtbaren Bereich, GIFs/GIFV in Schleife.
- **Audio & Podcasts** im dauerhaften **Mini-Player** (läuft beim Navigieren weiter, merkt sich die Position, Geschwindigkeit, Media-Session).
- **Eingebettete Player** für YouTube (datensparsam über youtube-nocookie), Vimeo, PeerTube, Twitch, Spotify, SoundCloud, Dailymotion.

### Verfassen
- **Crossposting**: ein Beitrag an mehrere Konten und Netzwerke gleichzeitig. Zu lange Texte werden für Bluesky automatisch als **nummerierter Thread** veröffentlicht; Zeichenzähler je Konto.
- Bilder, Videos, GIFs, Audio (Mastodon) mit **Alternativtext**, Einfügen aus der Zwischenablage und per Drag & Drop.
- Mastodon: Sichtbarkeit, Inhaltswarnung, sensible Medien, **Umfragen**, Sprache, **Planen**, Zitier-Erlaubnis, Bearbeiten.
- Bluesky: **Link-Vorschaukarten**, Inhaltslabels, **wer darf antworten** (Threadgate), Zitieren verbieten (Postgate), Video-Upload über den Bluesky-Videodienst.
- Autovervollständigung für @Erwähnungen (und #Hashtags auf Mastodon-Servern), Emoji-Auswahl inkl. Server-Emojis, Entwürfe werden gesichert.

### RSS
- **RSS-Konten**: RSS-Feeds werden wie andere Konten hinzugefügt („Konto hinzufügen → RSS-Konto“), frei benannt, sortiert und entfernt. Mehrere Konten halten Ordnung – etwa eines für Nachrichten und eines für Sport; jedes erscheint als eigener Reiter, als Spalte und in kombinierten Feeds.
- **Vordatierte Einträge** (Datum in der Zukunft) stehen dort im Feed, wo AUTEVICO Mediaverse Feeds sie entdeckt hat, und rutschen erst an ihre Datumsstelle, wenn das Datum erreicht ist – sie drängeln sich also nicht dauerhaft nach oben.
- **Neu datierte und überarbeitete Einträge**: Setzt ein Feed nur das Datum eines bekannten Eintrags neu (etwa auf den Abrufzeitpunkt), bleibt der Eintrag an seiner Stelle. Wird er dagegen deutlich überarbeitet – neuer Titel oder spürbar geänderter Text, erkannt über einen kleinen Fingerabdruck –, rückt er als „Artikel überarbeitet“ wieder nach oben (höchstens einmal pro Stunde, z. B. bei Livetickern) und gilt wieder als ungelesen; das ursprüngliche Datum bleibt sichtbar. Tippfehlerkorrekturen lösen das nicht aus. Einträge ohne Datum stehen dort, wo sie entdeckt wurden. Deutsche Datumsangaben („Sa, 12 Dez 2026 … MEZ“) werden erkannt.
- **Einstellungen je RSS-Konto** (Menü des Kontos → „Einstellungen …“): Reihenfolge **nach Datum** oder **nach Empfangszeit** (neue Artikel erscheinen oben, sobald AUTEVICO Mediaverse Feeds sie abruft – auch rückdatierte; beim ersten Abruf eines Feeds wird sein Bestand nach Datum eingeordnet) sowie **„Überarbeitete Artikel melden“** ein/aus.
- Hinweise auf nicht erreichbare Feeds lassen sich **ausblenden** (bis zum nächsten Programmstart).
- Feeds aus beliebigen Webseiten per **Autodiscovery**; bekannte Quellen wie YouTube-Kanäle, Reddit, GitHub-Releases, Bluesky- und Mastodon-Profile.
- RSS 0.9x/1.0/2.0, Atom, **JSON Feed**, Podcasts (Enclosures, iTunes), Media RSS.
- **Reader-Ansicht**, gelesen/ungelesen, Merken, **OPML-Import/-Export** (Ordner werden zu RSS-Konten), Artikel in einem Beitrag teilen.

### Desktop
- **Automatische Updates**: Die App sucht beim Start und alle 6 Stunden nach einer neuen Version. Sie wird heruntergeladen, ihre Signatur geprüft und nach einem Klick installiert – unter Windows, macOS und mit AppImage, .deb und .rpm. Das Arch-Paket überlässt Updates pacman; die portable Version weist auf neue Downloads hin. Quelle sind die GitHub-Releases dieses Repositorys – dafür muss es öffentlich sein.
- **Spaltenansicht** („Spalten“ in der Seitenleiste): beliebig viele Feeds, kombinierte Feeds und Mitteilungen nebeneinander, jede Spalte scrollt für sich; Spalten verschieben, entfernen; jede Spalte kann eigene Breite haben (Ziehgriff am rechten Rand, Pfeiltasten oder Menü im Spaltenkopf; Doppelklick auf den Griff stellt die allgemeine Breite wieder her). Spalten außerhalb des Fensters erreicht man über die Pfeile am Rand, die Bildlaufleiste, das Mausrad über den Spaltenköpfen (oder mit Umschalttaste) und Alt+←/→.
- **Windows-Installer**: fragt zuerst nach der Sprache des Setups (vorausgewählt ist die Systemsprache, sonst Englisch) und installiert standardmäßig **für alle Nutzer** in den Programme-Ordner; alternativ nur für das eigene Konto. Wer das Setup ohne Administratorrechte startet, bekommt die Auswahl ebenfalls – „für alle Nutzer“ startet das Setup dann mit Administratorrechten neu (Windows fragt nach). Eine bisherige Installation nur für das eigene Konto wird dabei ersetzt; Konten und Einstellungen bleiben erhalten.
- Eigenes Programmfenster, das sich Größe und Position merkt; nur eine Instanz gleichzeitig.
- Deutsche **Menüleiste** (Datei, Bearbeiten, Gehe zu, Ansicht, Fenster, Hilfe) mit Tastenkürzeln: `Strg/⌘+N` neuer Beitrag, `Strg/⌘+1…9` Bereiche, `Strg/⌘+F` Suche, `F5` aktualisieren, `Strg/⌘+Plus/Minus/0` Zoom, `⌘+,` Einstellungen (macOS).
- **Systembenachrichtigungen** bei neuen Mitteilungen und Nachrichten, **Zähler im Dock/in der Taskleiste**.
- Anmeldung bei Mastodon & Co. in einem eigenen **Anmeldefenster**.
- Alle Netzwerkzugriffe laufen direkt aus dem Programm – RSS-Feeds und Link-Vorschauen funktionieren ohne Proxy.
- Layout passt sich der Fenstergröße an (dreispaltig, Icon-Leiste, kompakte Ansicht), Farbschemata **Hell, Gedimmt, Dunkel, System**, Schriftgröße, reduzierte Bewegung.

### Android und iOS/iPadOS
- Derselbe Funktionsumfang wie auf dem Desktop, mit der kompakten Ansicht für Handys und der Tablet-Ansicht auf iPad und großen Android-Geräten.
- Anmeldung bei Mastodon, Pixelfed und Misskey über den **Systembrowser**; danach kehrt die App über ihre eigene Adresse (`autevico-mediaverse-feeds://`) automatisch zurück.
- Links öffnen im Systembrowser, Exporte (Einstellungen, OPML) werden über den Speichern-Dialog des Systems abgelegt.
- App-Symbol nach den Vorgaben der Systeme: unter Android als adaptives Symbol mit einfarbiger Variante für Designs mit Themensymbolen, unter iOS/iPadOS mit heller, dunkler und eingefärbter Variante.

## Eigenes Iconset & Programmsymbol

- `src/icons/iconset.ts` enthält über 100 eigens gezeichnete Icons im 24-px-Raster (1,9 px Linie, runde Enden), inkl. gefüllter Varianten für aktive Zustände.
- Das **Programmsymbol** zeigt Feed-Bögen und ein **F** auf einem violetten Farbverlauf (#660066 → #990099).
- `npm run icons` erzeugt alles aus `scripts/brand.mjs`: die einzelnen Icons und eine Übersicht in `public/icons/set/`, die Web-Symbole in `public/`, die Programmsymbole für Windows (.ico), macOS (.icns, mit Squircle-Form und Schatten nach Apple-Vorgabe), Linux und die Bilder des Windows-Installers in `src-tauri/icons/` sowie die Symbole für Android (adaptiv, Vektor) und iOS/iPadOS (hell, dunkel, eingefärbt) in `src-tauri/mobile/`.

## Entwickeln & selbst bauen

Voraussetzungen: [Node.js](https://nodejs.org) 24 oder neuer (die offiziellen Builds verwenden Node.js 26, siehe `.nvmrc`), [Rust](https://rustup.rs) 1.100 oder neuer und die [Systemvoraussetzungen von Tauri](https://v2.tauri.app/start/prerequisites/) (unter Linux u. a. WebKitGTK 4.1).

```bash
npm install
npm run dev          # startet die App im Entwicklungsmodus (mit Hot Reload)
```

Pakete für das eigene System bauen (Ergebnis in `src-tauri/target/release/bundle/`):

```bash
npm run dist
```

Nur das Programm ohne Installer bauen: `npm run app`. Handy-Versionen (benötigen Android SDK und NDK bzw. Xcode 26 auf einem Mac): `npx tauri android init` und `npm run android`, `npx tauri ios init` und `npm run ios`.

Tests:

```bash
npm test                              # Unit-Tests (Vitest)
cargo test --manifest-path src-tauri/Cargo.toml   # Tests des Rust-Teils
npm run build && npm run e2e          # Oberfläche mit Testdaten in Chromium, mit Screenshots
npm run e2e:video                     # Videowiedergabe (BROWSER=webkit für die Engine von macOS/iOS/Linux)
npm run app && npm run launch-check   # startet das fertige Programm und prüft, dass die Oberfläche lädt
```

## Hinweise

- **Bluesky-Anmeldung**: Bitte ein **App-Passwort** verwenden (Einstellungen → Datenschutz und Sicherheit → App-Passwörter). Für Chats muss beim Erstellen „Zugriff auf Direktnachrichten“ aktiviert sein.
- **Fediverse-Anmeldung** öffnet die Anmeldeseite deines Servers in einem eigenen Fenster (am Handy im Systembrowser, danach geht es automatisch zurück in die App); die App registriert sich dort automatisch als „AUTEVICO Mediaverse Feeds“. Alternativ kann ein Zugriffstoken (Rechte `read write follow push`) eingetragen werden.
- **Datenhaltung**: Konten, Zugangsdaten, Feeds und Einstellungen liegen ausschließlich lokal auf dem Gerät, im Datenordner des Programms.
- **Lemmy, PieFed und PeerTube** haben keine App-Registrierung per OAuth; die Anmeldung erfolgt deshalb mit Benutzername und Passwort direkt beim Server (das Passwort wird nicht gespeichert, nur das zurückgegebene Token).
- **Netzwerk-Eigenheiten**: Lemmy/PieFed-Beiträge brauchen einen Titel und eine Community, Spark-Beiträge mindestens ein Foto oder Video, PeerTube- und Skylight-Beiträge ein Video. Der Editor zeigt fehlende Angaben je Konto an.
- Nicht unterstützt: Anmeldung bei Bluesky per OAuth – sie setzt eine öffentlich erreichbare Client-Beschreibung (`client-metadata.json` unter einer festen https-Adresse) voraus; bis dahin erfolgt die Anmeldung mit App-Passwort.

## Architektur

```
src-tauri/      Native App-Hülle in Rust (Tauri 2)
  src/
    lib.rs        Start, Plugins, Hauptfenster
    net.rs        Netzwerkbrücke: Anfragen an fremde Server ohne CORS-Beschränkung
    oauth.rs      Anmeldung (eigenes Fenster bzw. Systembrowser und Deep Link)
    updates.rs    automatische Updates (Tauri-Updater bzw. GitHub-Releases)
    menu.rs       deutsche Menüleiste und Zoom
    platform.rs   Protokoll, Badge, Dateien speichern, Selbsttest
  icons/        Programmsymbole und Installer-Bilder (erzeugt)
  mobile/       Symbole für Android und iOS/iPadOS (erzeugt), Android-Signierung
src/
  api/          Netzwerk-Adapter mit gemeinsamer Schnittstelle (client.ts)
    atproto.ts    Bluesky / AT Protocol (@atproto/api)
    spark.ts      Spark (so.sprk.* über den Spark-AppView)
    skylight.ts   Skylight (Video-Feeds wie in der Skylight-App, auf Bluesky-Daten)
    mastodon.ts   Mastodon-kompatible API (Mastodon, Pixelfed, Akkoma, GoToSocial …)
    misskey.ts    Misskey-API (MiAuth, Notes, Chats)
    lemmy.ts      Lemmy (/api/v3) und PieFed (/api/alpha)
    peertube.ts   PeerTube-REST-API (Videos, Kommentare, Upload, Playlists, Planung, Verlauf)
    nostr.ts      Nostr über Relays (nostr-tools): Notizen, Bilder, Videos, Artikel, Umfragen, Listen, Zaps, Nachrichten
    nostr-signer.ts  Signieren und Verschlüsseln: Schlüssel in der App oder Signier-App (NIP-46), NIP-17-Umschläge
    registry.ts   wählt den passenden Adapter je Konto
    rss.ts        RSS/Atom/JSON-Feed-Parser, Autodiscovery, OPML
    merge.ts      chronologisches Zusammenführen mehrerer paginierter Feeds
    types.ts      gemeinsames Datenmodell (UPost, UProfile, UNotification …)
  components/   Beitragskarten, Medien/Player, Editor, Lightbox, Layout
  pages/        Startseite, Feeds, Threads, Profile, Mitteilungen, Suche, Chats, RSS …
  state/        Zustand (zustand, persistiert) für Konten, Mixe, RSS, Einstellungen
  lib/native.ts Brücke zur App-Hülle (Netzwerk, Anmeldung, Updates, Menü)
  icons/        Iconset von AUTEVICO Mediaverse Feeds
scripts/        Symbole erzeugen, Startprüfung, Release-Dateien und Update-Manifest
e2e/            Rauchtest der Oberfläche und Videotest (Playwright)
.github/        Automatischer Bau für Windows, macOS, Linux, Android und iOS/iPadOS
```

## Lizenz

GNU General Public License v3.0 oder neuer – siehe [LICENSE](LICENSE).
