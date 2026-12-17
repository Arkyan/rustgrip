/** SQLite over SSH: a database file on a server, opened with its sqlite3 (connection dialog). */
export default {
  "Where the database file is": "Speicherort der Datenbankdatei",
  "Local file": "Lokale Datei",
  "On a server, over SSH": "Auf einem Server, über SSH",
  "Database file on the server": "Datenbankdatei auf dem Server",
  "(absolute, or relative to the SSH user's home)": "(absolut oder relativ zum Home-Verzeichnis des SSH-Benutzers)",
  "sqlite3 binary": "sqlite3-Programm",
  "The server's sqlite3 command-line tool (3.28 or later) runs the queries: the file is never copied.":
    "Das sqlite3-Kommandozeilentool des Servers (3.28 oder neuer) führt die Abfragen aus: Die Datei wird nie kopiert.",
  "Create the database file if it doesn't exist": "Datenbankdatei erstellen, falls nicht vorhanden",
  "Queries run in the server's sqlite3 (sudo apt install sqlite3 if it's missing). Writing needs write access to the file and to its folder (journal, -wal and -shm files sit next to the database). Other programs can keep using the database: a locked database is waited for up to 5 s.":
    "Abfragen laufen im sqlite3 des Servers (sudo apt install sqlite3, falls es fehlt). Zum Schreiben ist Schreibzugriff auf die Datei und ihren Ordner nötig (Journal-, -wal- und -shm-Dateien liegen neben der Datenbank). Andere Programme können die Datenbank weiter nutzen: Auf eine gesperrte Datenbank wird bis zu 5 s gewartet.",
  "SSH server": "SSH-Server",
};
