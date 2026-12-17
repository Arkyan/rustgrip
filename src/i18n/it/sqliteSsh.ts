/** SQLite over SSH: a database file on a server, opened with its sqlite3 (connection dialog). */
export default {
  "Where the database file is": "Posizione del file di database",
  "Local file": "File locale",
  "On a server, over SSH": "Su un server, via SSH",
  "Database file on the server": "File di database sul server",
  "(absolute, or relative to the SSH user's home)": "(assoluto, o relativo alla home dell'utente SSH)",
  "sqlite3 binary": "Binario sqlite3",
  "The server's sqlite3 command-line tool (3.28 or later) runs the queries: the file is never copied.":
    "Lo strumento da riga di comando sqlite3 del server (3.28 o successivo) esegue le query: il file non viene mai copiato.",
  "Create the database file if it doesn't exist": "Crea il file di database se non esiste",
  "Queries run in the server's sqlite3 (sudo apt install sqlite3 if it's missing). Writing needs write access to the file and to its folder (journal, -wal and -shm files sit next to the database). Other programs can keep using the database: a locked database is waited for up to 5 s.":
    "Le query vengono eseguite nel sqlite3 del server (sudo apt install sqlite3 se manca). Scrivere richiede il permesso di scrittura sul file e sulla sua cartella (i file di journal, -wal e -shm si trovano accanto al database). Altri programmi possono continuare a usare il database: un database bloccato viene atteso fino a 5 s.",
  "SSH server": "Server SSH",
};
