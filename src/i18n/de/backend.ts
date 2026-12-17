/** Messages of the Rust side (src/i18n.ts, translateBackend): the exact ones, then the patterns,
 *  whose key is the English text with $1, $2... for the parts the pattern captures. */
export default {
  // MongoDB
  "This is a MongoDB connection: SQL features don't apply to it": "Dies ist eine MongoDB-Verbindung: SQL-Funktionen gelten hier nicht",
  "This isn't a MongoDB connection": "Dies ist keine MongoDB-Verbindung",
  "MongoDB connections don't open SQL sessions": "MongoDB-Verbindungen öffnen keine SQL-Sitzungen",
  "The document changed meanwhile: reload it and edit it again": "Das Dokument wurde zwischenzeitlich geändert: Laden Sie es neu und bearbeiten Sie es erneut",
  "The document no longer exists": "Das Dokument existiert nicht mehr",
  "The document has no _id": "Das Dokument hat keine _id",
  "The _id of a document can't change: insert a copy with the new _id and delete this one":
    "Die _id eines Dokuments kann sich nicht ändern: Fügen Sie eine Kopie mit der neuen _id ein und löschen Sie dieses",
  "The _id index can't be dropped": "Der _id-Index kann nicht gelöscht werden",
  "An index needs at least one key": "Ein Index braucht mindestens einen Schlüssel",
  "Stopped: the operation was killed on the server": "Angehalten: Die Operation wurde auf dem Server beendet",
  "These results are no longer available: run the statement again": "Diese Ergebnisse sind nicht mehr verfügbar: Führen Sie die Anweisung erneut aus",
  "Invalid MongoDB URI": "Ungültige MongoDB-URI",
  "Set the CA file and the client certificate in the TLS fields, not in the URI": "Geben Sie die CA-Datei und das Client-Zertifikat in den TLS-Feldern an, nicht in der URI",
  "Proxy options of the URI aren't supported (use an SSH tunnel)": "Proxy-Optionen der URI werden nicht unterstützt (verwenden Sie einen SSH-Tunnel)",
  "A mongodb+srv:// URI can't go through an SSH tunnel: give one server's host and port instead":
    "Eine mongodb+srv://-URI kann nicht durch einen SSH-Tunnel gehen: Geben Sie stattdessen Host und Port eines Servers an",
  // Redis
  "Timed out connecting to Redis (a server that only accepts TLS does this when TLS is off)":
    "Zeitüberschreitung beim Verbinden mit Redis (so verhält sich ein Server, der nur TLS akzeptiert, wenn TLS deaktiviert ist)",
  "The Redis database is a number (0 to 15 on a default server)": "Die Redis-Datenbank ist eine Zahl (0 bis 15 bei einem Standardserver)",
  "This is a Redis connection: SQL features don't apply to it": "Dies ist eine Redis-Verbindung: SQL-Funktionen gelten hier nicht",
  "This isn't a Redis connection": "Dies ist keine Redis-Verbindung",
  "Redis connections don't open SQL sessions": "Redis-Verbindungen öffnen keine SQL-Sitzungen",
  "The key no longer exists": "Der Schlüssel existiert nicht mehr",
  "The key name can't be empty": "Der Schlüsselname darf nicht leer sein",
  "The time to live must be more than 0": "Die Lebensdauer muss größer als 0 sein",
  "The list changed meanwhile: refresh it and try again": "Die Liste wurde zwischenzeitlich geändert: Aktualisieren Sie sie und versuchen Sie es erneut",
  "The key changed meanwhile: refresh it and try again": "Der Schlüssel wurde zwischenzeitlich geändert: Aktualisieren Sie ihn und versuchen Sie es erneut",
  "A stream entry needs at least one field": "Ein Stream-Eintrag braucht mindestens ein Feld",
  "Invalid base64 value": "Ungültiger Base64-Wert",
  "Unbalanced quotes in the command": "Nicht geschlossene Anführungszeichen im Befehl",
  "Stopped: the console's connection was closed (it reconnects on the next command)":
    "Angehalten: Die Verbindung der Konsole wurde geschlossen (sie verbindet sich beim nächsten Befehl neu)",
  "SQLite over SSH needs the SSH server's settings": "SQLite über SSH benötigt die Einstellungen des SSH-Servers",
  "Query cancelled. Stopping a query ends the remote sqlite3 process: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings were reset. The next query starts a new one.":
    "Abfrage abgebrochen. Das Anhalten einer Abfrage beendet den entfernten sqlite3-Prozess: Eine offene Transaktion wurde zurückgesetzt, und temporäre Tabellen, per ATTACH angehängte Datenbanken und PRAGMA-Einstellungen wurden zurückgesetzt. Die nächste Abfrage startet einen neuen.",
  "The SSH server didn't run the sqlite3 launcher in time (20 s)": "Der SSH-Server hat sqlite3 nicht rechtzeitig gestartet (20 s)",
  "Enter the path of the database file on the server": "Geben Sie den Pfad der Datenbankdatei auf dem Server ein",
  "The path of the database file can't contain line breaks": "Der Pfad der Datenbankdatei darf keine Zeilenumbrüche enthalten",
  "The path names the home folder: add the database file's name": "Der Pfad bezeichnet das Home-Verzeichnis: Fügen Sie den Namen der Datenbankdatei hinzu",
  "Only ~/ (your own home folder) is understood in the path: write the full path instead":
    "Im Pfad wird nur ~/ (Ihr eigenes Home-Verzeichnis) verstanden: Schreiben Sie stattdessen den vollständigen Pfad",
  "The path names a folder: add the database file's name": "Der Pfad bezeichnet einen Ordner: Fügen Sie den Namen der Datenbankdatei hinzu",
  "SQL sent over SSH can't contain NUL characters": "Über SSH gesendetes SQL darf keine NUL-Zeichen enthalten",
  "sqlite3 dot-commands (.tables, .schema...) aren't available here: use SQL (e.g. SELECT name FROM sqlite_master)":
    "Punktbefehle von sqlite3 (.tables, .schema...) sind hier nicht verfügbar: Verwenden Sie SQL (z. B. SELECT name FROM sqlite_master)",
  "Not connected": "Nicht verbunden",
  "Unknown connection": "Unbekannte Verbindung",
  "No SQLite file selected": "Keine SQLite-Datei ausgewählt",
  "Virtual tables can't be rebuilt": "Virtuelle Tabellen können nicht neu aufgebaut werden",
  "Can't rebuild this table: no column is left to copy": "Diese Tabelle kann nicht neu aufgebaut werden: Es bleibt keine Spalte zum Kopieren",
  "Table rebuilds are for SQLite": "Der Neuaufbau von Tabellen ist nur für SQLite",
  "The primary key index can't be dropped from here.": "Der Primärschlüsselindex kann hier nicht gelöscht werden.",
  "Cannot target a row without a primary key": "Ohne Primärschlüssel kann keine Zeile gezielt angesprochen werden",
  "RustGrip only reads and writes files chosen in its file dialogs":
    "RustGrip liest und schreibt nur Dateien, die in seinen Dateidialogen ausgewählt wurden",
  "File is larger than 50 MB": "Die Datei ist größer als 50 MB",
  "The file isn't UTF-8 text": "Die Datei ist kein UTF-8-Text",
  "Export path must be absolute": "Der Exportpfad muss absolut sein",
  "Map at least one CSV column to a table column": "Ordnen Sie mindestens eine CSV-Spalte einer Tabellenspalte zu",
  "The delimiter must be a single character": "Das Trennzeichen muss ein einzelnes Zeichen sein",
  "No such table or view": "Tabelle oder Sicht nicht gefunden",
  "Folder name can't be empty": "Der Ordnername darf nicht leer sein",
  "No SSH agent is running: start the OpenSSH Authentication Agent service or Pageant":
    "Kein SSH-Agent aktiv: Starten Sie den Dienst „OpenSSH Authentication Agent“ oder Pageant",
  "No SSH agent is running: SSH_AUTH_SOCK doesn't lead to one": "Kein SSH-Agent aktiv: SSH_AUTH_SOCK führt zu keinem Agent",
  "No SSH agent found: SSH_AUTH_SOCK isn't set": "Kein SSH-Agent gefunden: SSH_AUTH_SOCK ist nicht gesetzt",
  "The SSH agent holds no keys: add one with ssh-add": "Der SSH-Agent enthält keine Schlüssel: Fügen Sie einen mit ssh-add hinzu",
  "This result is no longer open: run the query again to get more rows":
    "Dieses Ergebnis ist nicht mehr geöffnet: Führen Sie die Abfrage erneut aus, um weitere Zeilen zu erhalten",
  "The query stopped unexpectedly": "Die Abfrage wurde unerwartet beendet",
  "Query cancelled": "Abfrage abgebrochen",
  "Nothing to explain: put the cursor on a statement": "Nichts zu erklären: Setzen Sie den Cursor auf eine Anweisung",
  "Explain works on one statement: put the cursor on it or select only that statement":
    "Erklären funktioniert mit einer einzigen Anweisung: Setzen Sie den Cursor darauf oder wählen Sie nur diese Anweisung aus",
  "SQLite has no EXPLAIN ANALYZE: use Explain without Analyze": "SQLite hat kein EXPLAIN ANALYZE: Verwenden Sie Erklären ohne Analysieren",
  "Analyze runs the statement, and MySQL / MariaDB can't always undo a write (MyISAM tables, implicit commits): only SELECT statements are analyzed there. Use Explain without Analyze for this one.":
    "Analysieren führt die Anweisung aus, und MySQL / MariaDB können einen Schreibvorgang nicht immer rückgängig machen (MyISAM-Tabellen, implizite Commits): Dort werden nur SELECT-Anweisungen analysiert. Verwenden Sie für diese Erklären ohne Analysieren.",
  "A client certificate needs its private key: choose the client key too":
    "Ein Client-Zertifikat braucht seinen privaten Schlüssel: Wählen Sie auch den Client-Schlüssel aus",
  "A client key needs its certificate: choose the client certificate too":
    "Ein Client-Schlüssel braucht sein Zertifikat: Wählen Sie auch das Client-Zertifikat aus",
  "The client key doesn't match the client certificate": "Der Client-Schlüssel passt nicht zum Client-Zertifikat",
  "The client key's type isn't supported (use RSA, ECDSA or Ed25519)": "Der Typ des Client-Schlüssels wird nicht unterstützt (verwenden Sie RSA, ECDSA oder Ed25519)",
  '"Verify full" can\'t check the host name through an SSH tunnel (the server is reached as 127.0.0.1). Use "Verify CA": the tunnel already encrypts the traffic up to the SSH server.':
    "„Zertifikat + Hostnamen prüfen“ kann den Hostnamen durch einen SSH-Tunnel nicht prüfen (der Server wird als 127.0.0.1 erreicht). Wählen Sie „Zertifikat prüfen“: Der Tunnel verschlüsselt den Verkehr bereits bis zum SSH-Server.",
  // Console transactions
  "The transaction had failed (an error aborted it), so it was rolled back: nothing was committed":
    "Die Transaktion war fehlgeschlagen (ein Fehler hat sie abgebrochen) und wurde deshalb zurückgesetzt: Nichts wurde festgeschrieben",
  "The console's transaction failed (an error aborted it): roll it back before saving":
    "Die Transaktion der Konsole ist fehlgeschlagen (ein Fehler hat sie abgebrochen): Setzen Sie sie vor dem Speichern zurück",
  // Query parameters
  "A value contains a NUL character (\\0), which Postgres text can't hold":
    "Ein Wert enthält ein NUL-Zeichen (\\0), das Postgres-Text nicht aufnehmen kann",
  // Data compare
  "Comparison cancelled": "Vergleich abgebrochen",
  "Pick the key columns that match the rows of both tables": "Wählen Sie die Schlüsselspalten, über die die Zeilen beider Tabellen zugeordnet werden",
  "This comparison is no longer available: compare again": "Dieser Vergleich ist nicht mehr verfügbar: Vergleichen Sie erneut",
  "The tables of one sync script must all be on the same target connection": "Die Tabellen eines Synchronisierungsskripts müssen alle auf derselben Zielverbindung liegen",

  // Patterns
  // Data compare
  "The key isn't unique in the source table $1: two rows have the same key. Pick other key columns.":
    "Der Schlüssel ist in der Quelltabelle $1 nicht eindeutig: Zwei Zeilen haben denselben Schlüssel. Wählen Sie andere Schlüsselspalten.",
  "The key isn't unique in the target table $1: two rows have the same key. Pick other key columns.":
    "Der Schlüssel ist in der Zieltabelle $1 nicht eindeutig: Zwei Zeilen haben denselben Schlüssel. Wählen Sie andere Schlüsselspalten.",
  "The rows of the source table $1 didn't come in key order, so they can't be compared.":
    "Die Zeilen der Quelltabelle $1 kamen nicht in Schlüsselreihenfolge an und können daher nicht verglichen werden.",
  "The rows of the target table $1 didn't come in key order, so they can't be compared.":
    "Die Zeilen der Zieltabelle $1 kamen nicht in Schlüsselreihenfolge an und können daher nicht verglichen werden.",
  "The key column $1 isn't in both tables": "Die Schlüsselspalte $1 ist nicht in beiden Tabellen vorhanden",
  "Table $1 not found": "Tabelle $1 nicht gefunden",
  "Not every differing row of $1 was kept: save the full script to a file instead":
    "Nicht alle unterschiedlichen Zeilen von $1 wurden behalten: Speichern Sie stattdessen das vollständige Skript in einer Datei",
  "A statement on $1 changed $2 rows instead of 1 (the target changed since the comparison?). Nothing was changed: compare again.":
    "Eine Anweisung auf $1 hat $2 Zeilen statt 1 geändert (hat sich das Ziel seit dem Vergleich geändert?). Es wurde nichts geändert: Vergleichen Sie erneut.",
  "Updating a sequence failed: $1. Nothing was changed.": "Aktualisieren einer Sequenz fehlgeschlagen: $1. Es wurde nichts geändert.",
  "Its key column $1 is compared by value with the other table's, of another type: its values here must all be written the same way (dates as YYYY-MM-DD HH:MM:SS).":
    "Ihre Schlüsselspalte $1 wird nach Wert mit der der anderen Tabelle verglichen, die einen anderen Typ hat: Ihre Werte müssen hier alle gleich geschrieben sein (Datumswerte als JJJJ-MM-TT HH:MM:SS).",
  "Statement $1 failed: $2. Nothing was changed.":
    "Anweisung $1 fehlgeschlagen: $2. Es wurde nichts geändert.",
  "Statement $1 of $2 failed: $3. The $4 statement(s) before it were already applied (MySQL can't roll back DDL).":
    "Anweisung $1 von $2 fehlgeschlagen: $3. Die $4 vorherige(n) Anweisung(en) wurde(n) bereits angewendet (MySQL kann DDL nicht zurücksetzen).",
  "Row $1 failed: $2. Nothing was saved.":
    "Zeile $1 fehlgeschlagen: $2. Es wurde nichts gespeichert.",
  "A row $1 matched $2 rows instead of 1 (row changed or deleted meanwhile?). Nothing was saved.":
    "Zeile $1 traf $2 Zeilen statt 1 (zwischenzeitlich geändert oder gelöscht?). Es wurde nichts gespeichert.",
  "Lines $1–$2: $3. Nothing was imported.":
    "Zeilen $1–$2: $3. Es wurde nichts importiert.",
  "SSH host key for $1 has CHANGED (expected $2, got $3). Refusing to connect: this could be a man-in-the-middle attack.":
    "Der SSH-Hostschlüssel von $1 hat sich GEÄNDERT (erwartet $2, erhalten $3). Verbindung abgelehnt: Dies könnte ein Man-in-the-Middle-Angriff sein.",
  "SSH authentication failed for $1":
    "SSH-Authentifizierung für $1 fehlgeschlagen",
  "None of the SSH agent's keys was accepted for $1":
    "Keiner der Schlüssel des SSH-Agents wurde für $1 akzeptiert",
  "The jump host can't reach the SSH server $1 ($2)":
    "Der Jump-Host kann den SSH-Server $1 nicht erreichen ($2)",
  "The SSH key $1 is protected by a passphrase: enter it in \"Key passphrase\"":
    "Der SSH-Schlüssel $1 ist durch eine Passphrase geschützt: Geben Sie sie unter „Passphrase des Schlüssels“ ein",
  "Can't decrypt the SSH key $1: wrong passphrase? ($2)":
    "SSH-Schlüssel $1 kann nicht entschlüsselt werden: falsche Passphrase? ($2)",
  "Can't read the SSH key $1: $2":
    "SSH-Schlüssel $1 kann nicht gelesen werden: $2",
  "SSH key: $1":
    "SSH-Schlüssel: $1",
  "Can't read the client certificate $1: $2":
    "Client-Zertifikat $1 kann nicht gelesen werden: $2",
  "Can't read the client key $1: $2":
    "Client-Schlüssel $1 kann nicht gelesen werden: $2",
  "$1 isn't a PEM certificate (-----BEGIN CERTIFICATE-----)":
    "$1 ist kein PEM-Zertifikat (-----BEGIN CERTIFICATE-----)",
  "$1 isn't a PEM private key (PKCS#8, RSA or EC)":
    "$1 ist kein privater PEM-Schlüssel (PKCS#8, RSA oder EC)",
  "The client key $1 is protected by a passphrase, which RustGrip can't use. Save a copy without it ($2) and keep that file private.":
    "Der Client-Schlüssel $1 ist durch eine Passphrase geschützt, die RustGrip nicht verwenden kann. Speichern Sie eine Kopie ohne Passphrase ($2) und halten Sie diese Datei privat.",
  "The server rejected the client certificate ($1)":
    "Der Server hat das Client-Zertifikat abgelehnt ($1)",
  "CSV: $1":
    "CSV: $1",
  "The key is now a $1, not a $2":
    "Der Schlüssel ist jetzt vom Typ $1, nicht $2",
  "A key named \"$1\" already exists":
    "Ein Schlüssel namens „$1“ existiert bereits",
  "Unknown key type: $1":
    "Unbekannter Schlüsseltyp: $1",
  "Invalid stream id: $1":
    "Ungültige Stream-Id: $1",
  "\"$1\" isn't a number":
    "„$1“ ist keine Zahl",
  "\"$1\" isn't a valid host name":
    "„$1“ ist kein gültiger Hostname",
  "Can't read the CA certificate $1: $2":
    "CA-Zertifikat $1 kann nicht gelesen werden: $2",
  "Invalid CA certificate $1: $2":
    "Ungültiges CA-Zertifikat $1: $2",
  "Can't read the client certificate: $1":
    "Client-Zertifikat kann nicht gelesen werden: $1",
  "Connection lost: $1. The console reconnects on the next command (SELECT, MULTI and the other session state start over).":
    "Verbindung verloren: $1. Die Konsole verbindet sich beim nächsten Befehl neu (SELECT, MULTI und der übrige Sitzungszustand beginnen von vorn).",
  "Statement $1 failed: $2":
    "Anweisung $1 fehlgeschlagen: $2",
  "Can't reach the MongoDB server: $1":
    "MongoDB-Server nicht erreichbar: $1",
  "Can't reach the MongoDB server ($1)":
    "MongoDB-Server nicht erreichbar ($1)",
  "Authentication failed: $1":
    "Authentifizierung fehlgeschlagen: $1",
  "Invalid database name: $1":
    "Ungültiger Datenbankname: $1",
  "Invalid port in the URI: $1":
    "Ungültiger Port in der URI: $1",
  "Line $1, column $2: $3":
    "Zeile $1, Spalte $2: $3",
  "$1() isn't supported (the console isn't a JavaScript shell)":
    "$1() wird nicht unterstützt (die Konsole ist keine JavaScript-Shell)",
  "$1() isn't supported in the console":
    "$1() wird in der Konsole nicht unterstützt",
  "SQLite over SSH: the sqlite3 process on the server ended ($1). The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite über SSH: Der sqlite3-Prozess auf dem Server wurde beendet ($1). Die Sitzung wird bei der nächsten Abfrage neu geöffnet: Eine offene Transaktion wurde zurückgesetzt, und temporäre Tabellen, per ATTACH angehängte Datenbanken und PRAGMA-Einstellungen sind verloren.",
  "SQLite over SSH: the SSH connection was lost ($1). The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite über SSH: Die SSH-Verbindung ist verloren gegangen ($1). Die Sitzung wird bei der nächsten Abfrage neu geöffnet: Eine offene Transaktion wurde zurückgesetzt, und temporäre Tabellen, per ATTACH angehängte Datenbanken und PRAGMA-Einstellungen sind verloren.",
  "SQLite over SSH: the connection or the server's sqlite3 process was lost. The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite über SSH: Die Verbindung oder der sqlite3-Prozess des Servers ist verloren gegangen. Die Sitzung wird bei der nächsten Abfrage neu geöffnet: Eine offene Transaktion wurde zurückgesetzt, und temporäre Tabellen, per ATTACH angehängte Datenbanken und PRAGMA-Einstellungen sind verloren.",
  "The sqlite3 command-line tool isn't installed on the server (or isn't in the PATH of $1). PHP's pdo_sqlite doesn't include it. Install it (Debian / Ubuntu: sudo apt install sqlite3, RHEL / Fedora: sudo dnf install sqlite, Alpine: apk add sqlite), or give the path of a sqlite3 binary in \"sqlite3 binary\".":
    "Das sqlite3-Kommandozeilentool ist auf dem Server nicht installiert (oder nicht im PATH von $1). pdo_sqlite von PHP enthält es nicht. Installieren Sie es (Debian / Ubuntu: sudo apt install sqlite3, RHEL / Fedora: sudo dnf install sqlite, Alpine: apk add sqlite) oder geben Sie den Pfad eines sqlite3-Programms unter „sqlite3-Programm“ an.",
  "$1 wasn't found on the server (or isn't executable by $2)":
    "$1 wurde auf dem Server nicht gefunden (oder ist für $2 nicht ausführbar)",
  "sqlite3 $1 on the server is too old: RustGrip needs $2 or later (install a newer sqlite3, or give the path of one in \"sqlite3 binary\")":
    "sqlite3 $1 auf dem Server ist zu alt: RustGrip benötigt $2 oder neuer (installieren Sie ein neueres sqlite3 oder geben Sie dessen Pfad unter „sqlite3-Programm“ an)",
  "$1 is a folder on the server, not a database file":
    "$1 ist ein Ordner auf dem Server, keine Datenbankdatei",
  "$1 doesn't exist on the server. Check the path, or tick \"Create the database file if it doesn't exist\" to start a new database there.":
    "$1 existiert auf dem Server nicht. Prüfen Sie den Pfad oder kreuzen Sie „Datenbankdatei erstellen, falls nicht vorhanden“ an, um dort eine neue Datenbank anzulegen.",
  "$1 doesn't exist, and $2 can't create it: the folder $3 isn't writable":
    "$1 existiert nicht, und $2 kann die Datei nicht erstellen: Der Ordner $3 ist nicht beschreibbar",
  "$1 isn't readable by $2 (check its owner and permissions with ls -l on the server)":
    "$1 ist für $2 nicht lesbar (prüfen Sie Eigentümer und Berechtigungen mit ls -l auf dem Server)",
  "Can't read $1 as a SQLite database: $2":
    "$1 kann nicht als SQLite-Datenbank gelesen werden: $2",
  "Couldn't start sqlite3 on the server: $1":
    "sqlite3 konnte auf dem Server nicht gestartet werden: $1",
  "No answer from the SSH server $1 within $2 s":
    "Keine Antwort vom SSH-Server $1 innerhalb von $2 s",
  "$1: another process (the application?) kept the database locked for more than $2 s. Try again.":
    "$1: Ein anderer Prozess (die Anwendung?) hat die Datenbank länger als $2 s gesperrt. Versuchen Sie es erneut.",
  "No value for parameter ?$1":
    "Kein Wert für Parameter ?$1",
  "Can't rebuild this table: its SQL couldn't be read ($1)":
    "Diese Tabelle kann nicht neu aufgebaut werden: Ihr SQL konnte nicht gelesen werden ($1)",
  "Unknown column \"$1\"":
    "Unbekannte Spalte „$1“",
  "\"$1\" is a generated column: its definition can't be changed here":
    "„$1“ ist eine generierte Spalte: Ihre Definition kann hier nicht geändert werden",
  "The generated column \"$1\" uses the dropped column \"$2\"":
    "Die generierte Spalte „$1“ verwendet die gelöschte Spalte „$2“",
  "The primary key uses the dropped column \"$1\"":
    "Der Primärschlüssel verwendet die gelöschte Spalte „$1“",
  "Column \"$1\" appears twice in the rebuilt table":
    "Die Spalte „$1“ kommt in der neu aufgebauten Tabelle zweimal vor",
  "Couldn't find the relation $1 → $2 in the table's SQL":
    "Beziehung $1 → $2 im SQL der Tabelle nicht gefunden",
  "Couldn't find the UNIQUE constraint of $1 in the table's SQL":
    "UNIQUE-Constraint von $1 im SQL der Tabelle nicht gefunden",
  "Unsupported foreign key action: $1":
    "Nicht unterstützte Fremdschlüsselaktion: $1",
  "Invalid default $1: $2":
    "Ungültiger Standardwert $1: $2",
  "Foreign key violations: $1. Nothing was changed.":
    "Fremdschlüsselverletzungen: $1. Es wurde nichts geändert.",
  "The view \"$1\" would break: $2. Nothing was changed.":
    "Die Sicht „$1“ würde nicht mehr funktionieren: $2. Es wurde nichts geändert.",
  "A CHECK of \"$1\" uses the dropped column \"$2\": it goes away with it":
    "Ein CHECK von „$1“ verwendet die gelöschte Spalte „$2“: Er entfällt mit ihr",
  "The constraint $1 uses the dropped column \"$2\": it goes away with it":
    "Der Constraint $1 verwendet die gelöschte Spalte „$2“: Er entfällt mit ihr",
  "Index \"$1\" uses the dropped column \"$2\": it won't be recreated":
    "Der Index „$1“ verwendet die gelöschte Spalte „$2“: Er wird nicht neu erstellt",
  "Trigger \"$1\" mentions the dropped column \"$2\": it won't be recreated":
    "Der Trigger „$1“ erwähnt die gelöschte Spalte „$2“: Er wird nicht neu erstellt",
  // Test of a SQLite over SSH connection
  "SQLite $1 over SSH": "SQLite $1 über SSH",
  "sqlite3 $1 over SSH": "sqlite3 $1 über SSH",
  " doesn't exist yet: it will be created when you connect": " existiert noch nicht: Die Datei wird beim Verbinden erstellt",
  " · WAL mode (its -wal and -shm files sit next to it)": " · WAL-Modus (die -wal- und -shm-Dateien liegen daneben)",
  " · read-only: the file isn't writable by $1": " · schreibgeschützt: Die Datei ist für $1 nicht beschreibbar",
  " · read-only: its folder isn't writable by $1 (SQLite writes its journal / WAL files next to the database)": " · schreibgeschützt: Ihr Ordner ist für $1 nicht beschreibbar (SQLite schreibt seine Journal- / WAL-Dateien neben die Datenbank)",
};
