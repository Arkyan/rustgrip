/** Messages of the Rust side (src/i18n.ts, translateBackend): the exact ones, then the patterns,
 *  whose key is the English text with $1, $2... for the parts the pattern captures. */
export default {
  // MongoDB
  "This is a MongoDB connection: SQL features don't apply to it": "Questa è una connessione MongoDB: le funzioni SQL non si applicano",
  "This isn't a MongoDB connection": "Questa non è una connessione MongoDB",
  "MongoDB connections don't open SQL sessions": "Le connessioni MongoDB non aprono sessioni SQL",
  "The document changed meanwhile: reload it and edit it again": "Il documento è cambiato nel frattempo: ricaricalo e modificalo di nuovo",
  "The document no longer exists": "Il documento non esiste più",
  "The document has no _id": "Il documento non ha _id",
  "The _id of a document can't change: insert a copy with the new _id and delete this one":
    "L'_id di un documento non può cambiare: inserisci una copia con il nuovo _id ed elimina questo",
  "The _id index can't be dropped": "L'indice _id non può essere eliminato",
  "An index needs at least one key": "Un indice richiede almeno una chiave",
  "Stopped: the operation was killed on the server": "Interrotta: l'operazione è stata terminata sul server",
  "These results are no longer available: run the statement again": "Questi risultati non sono più disponibili: esegui di nuovo l'istruzione",
  "Invalid MongoDB URI": "URI MongoDB non valido",
  "Set the CA file and the client certificate in the TLS fields, not in the URI": "Indica il file CA e il certificato client nei campi TLS, non nell'URI",
  "Proxy options of the URI aren't supported (use an SSH tunnel)": "Le opzioni proxy dell'URI non sono supportate (usa un tunnel SSH)",
  "A mongodb+srv:// URI can't go through an SSH tunnel: give one server's host and port instead":
    "Un URI mongodb+srv:// non può passare per un tunnel SSH: indica invece host e porta di un server",
  // Redis
  "Timed out connecting to Redis (a server that only accepts TLS does this when TLS is off)":
    "Timeout durante la connessione a Redis (succede con un server che accetta solo TLS quando TLS è disattivato)",
  "The Redis database is a number (0 to 15 on a default server)": "Il database Redis è un numero (da 0 a 15 su un server predefinito)",
  "This is a Redis connection: SQL features don't apply to it": "Questa è una connessione Redis: le funzioni SQL non si applicano",
  "This isn't a Redis connection": "Questa non è una connessione Redis",
  "Redis connections don't open SQL sessions": "Le connessioni Redis non aprono sessioni SQL",
  "The key no longer exists": "La chiave non esiste più",
  "The key name can't be empty": "Il nome della chiave non può essere vuoto",
  "The time to live must be more than 0": "Il tempo di vita deve essere maggiore di 0",
  "The list changed meanwhile: refresh it and try again": "La lista è cambiata nel frattempo: aggiornala e riprova",
  "The key changed meanwhile: refresh it and try again": "La chiave è cambiata nel frattempo: aggiornala e riprova",
  "A stream entry needs at least one field": "Una voce di stream richiede almeno un campo",
  "Invalid base64 value": "Valore base64 non valido",
  "Unbalanced quotes in the command": "Virgolette non bilanciate nel comando",
  "Stopped: the console's connection was closed (it reconnects on the next command)":
    "Interrotta: la connessione della console è stata chiusa (si riconnette al comando successivo)",
  "SQLite over SSH needs the SSH server's settings": "SQLite via SSH richiede le impostazioni del server SSH",
  "Query cancelled. Stopping a query ends the remote sqlite3 process: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings were reset. The next query starts a new one.":
    "Query annullata. Interrompere una query termina il processo sqlite3 remoto: una transazione aperta è stata annullata, e le tabelle temporanee, i database collegati con ATTACH e le impostazioni PRAGMA sono stati reimpostati. La query successiva ne avvia uno nuovo.",
  "The SSH server didn't run the sqlite3 launcher in time (20 s)": "Il server SSH non ha avviato sqlite3 in tempo (20 s)",
  "Enter the path of the database file on the server": "Inserisci il percorso del file di database sul server",
  "The path of the database file can't contain line breaks": "Il percorso del file di database non può contenere interruzioni di riga",
  "The path names the home folder: add the database file's name": "Il percorso indica la cartella home: aggiungi il nome del file di database",
  "Only ~/ (your own home folder) is understood in the path: write the full path instead":
    "Nel percorso è riconosciuto solo ~/ (la tua cartella home): scrivi invece il percorso completo",
  "The path names a folder: add the database file's name": "Il percorso indica una cartella: aggiungi il nome del file di database",
  "SQL sent over SSH can't contain NUL characters": "L'SQL inviato via SSH non può contenere caratteri NUL",
  "sqlite3 dot-commands (.tables, .schema...) aren't available here: use SQL (e.g. SELECT name FROM sqlite_master)":
    "I comandi punto di sqlite3 (.tables, .schema...) non sono disponibili qui: usa SQL (ad es. SELECT name FROM sqlite_master)",
  "Not connected": "Non connesso",
  "Unknown connection": "Connessione sconosciuta",
  "No SQLite file selected": "Nessun file SQLite selezionato",
  "Virtual tables can't be rebuilt": "Le tabelle virtuali non possono essere ricostruite",
  "Can't rebuild this table: no column is left to copy": "Impossibile ricostruire questa tabella: non resta nessuna colonna da copiare",
  "Table rebuilds are for SQLite": "La ricostruzione delle tabelle è solo per SQLite",
  "The primary key index can't be dropped from here.": "L'indice della chiave primaria non può essere eliminato da qui.",
  "Cannot target a row without a primary key": "Impossibile individuare una riga senza chiave primaria",
  "RustGrip only reads and writes files chosen in its file dialogs":
    "RustGrip legge e scrive solo i file scelti nelle sue finestre di dialogo",
  "File is larger than 50 MB": "Il file supera i 50 MB",
  "The file isn't UTF-8 text": "Il file non è testo UTF-8",
  "Export path must be absolute": "Il percorso di esportazione deve essere assoluto",
  "Map at least one CSV column to a table column": "Associa almeno una colonna del CSV a una colonna della tabella",
  "The delimiter must be a single character": "Il separatore deve essere un solo carattere",
  "No such table or view": "Tabella o vista non trovata",
  "Folder name can't be empty": "Il nome della cartella non può essere vuoto",
  "No SSH agent is running: start the OpenSSH Authentication Agent service or Pageant":
    "Nessun agente SSH in esecuzione: avvia il servizio «OpenSSH Authentication Agent» o Pageant",
  "No SSH agent is running: SSH_AUTH_SOCK doesn't lead to one": "Nessun agente SSH in esecuzione: SSH_AUTH_SOCK non porta a nessun agente",
  "No SSH agent found: SSH_AUTH_SOCK isn't set": "Nessun agente SSH trovato: SSH_AUTH_SOCK non è impostato",
  "The SSH agent holds no keys: add one with ssh-add": "L'agente SSH non contiene chiavi: aggiungine una con ssh-add",
  "This result is no longer open: run the query again to get more rows":
    "Questo risultato non è più aperto: esegui di nuovo la query per ottenere altre righe",
  "The query stopped unexpectedly": "La query si è interrotta inaspettatamente",
  "Query cancelled": "Query annullata",
  "Nothing to explain: put the cursor on a statement": "Niente da spiegare: posiziona il cursore su un'istruzione",
  "Explain works on one statement: put the cursor on it or select only that statement":
    "Spiega funziona su una sola istruzione: posiziona il cursore su di essa o seleziona solo quell'istruzione",
  "SQLite has no EXPLAIN ANALYZE: use Explain without Analyze": "SQLite non ha EXPLAIN ANALYZE: usa Spiega senza Analizza",
  "Analyze runs the statement, and MySQL / MariaDB can't always undo a write (MyISAM tables, implicit commits): only SELECT statements are analyzed there. Use Explain without Analyze for this one.":
    "Analizza esegue l'istruzione, e MySQL / MariaDB non possono sempre annullare una scrittura (tabelle MyISAM, commit impliciti): lì vengono analizzate solo le istruzioni SELECT. Usa Spiega senza Analizza per questa.",
  "A client certificate needs its private key: choose the client key too":
    "Un certificato client richiede la sua chiave privata: scegli anche la chiave client",
  "A client key needs its certificate: choose the client certificate too":
    "Una chiave client richiede il suo certificato: scegli anche il certificato client",
  "The client key doesn't match the client certificate": "La chiave client non corrisponde al certificato client",
  "The client key's type isn't supported (use RSA, ECDSA or Ed25519)": "Il tipo della chiave client non è supportato (usa RSA, ECDSA o Ed25519)",
  '"Verify full" can\'t check the host name through an SSH tunnel (the server is reached as 127.0.0.1). Use "Verify CA": the tunnel already encrypts the traffic up to the SSH server.':
    "«Verifica certificato + nome host» non può controllare il nome host attraverso un tunnel SSH (il server è raggiunto come 127.0.0.1). Usa «Verifica certificato»: il tunnel cifra già il traffico fino al server SSH.",
  // Console transactions
  "The transaction had failed (an error aborted it), so it was rolled back: nothing was committed":
    "La transazione era fallita (un errore l'ha interrotta), quindi è stata annullata: nulla è stato confermato",
  "The console's transaction failed (an error aborted it): roll it back before saving":
    "La transazione della console è fallita (un errore l'ha interrotta): annullala prima di salvare",
  // Query parameters
  "A value contains a NUL character (\\0), which Postgres text can't hold":
    "Un valore contiene un carattere NUL (\\0), che il testo di Postgres non può contenere",
  // Data compare
  "Comparison cancelled": "Confronto annullato",
  "Pick the key columns that match the rows of both tables": "Scegli le colonne della chiave che abbinano le righe delle due tabelle",
  "This comparison is no longer available: compare again": "Questo confronto non è più disponibile: confronta di nuovo",
  "The tables of one sync script must all be on the same target connection": "Le tabelle di uno script di sincronizzazione devono essere tutte sulla stessa connessione di destinazione",

  // Patterns
  // Data compare
  "The key isn't unique in the source table $1: two rows have the same key. Pick other key columns.":
    "La chiave non è unica nella tabella di origine $1: due righe hanno la stessa chiave. Scegli altre colonne della chiave.",
  "The key isn't unique in the target table $1: two rows have the same key. Pick other key columns.":
    "La chiave non è unica nella tabella di destinazione $1: due righe hanno la stessa chiave. Scegli altre colonne della chiave.",
  "The rows of the source table $1 didn't come in key order, so they can't be compared.":
    "Le righe della tabella di origine $1 non sono arrivate nell'ordine della chiave, quindi non possono essere confrontate.",
  "The rows of the target table $1 didn't come in key order, so they can't be compared.":
    "Le righe della tabella di destinazione $1 non sono arrivate nell'ordine della chiave, quindi non possono essere confrontate.",
  "The key column $1 isn't in both tables": "La colonna della chiave $1 non è presente in entrambe le tabelle",
  "Table $1 not found": "Tabella $1 non trovata",
  "Not every differing row of $1 was kept: save the full script to a file instead":
    "Non tutte le righe diverse di $1 sono state mantenute: salva invece lo script completo in un file",
  "A statement on $1 changed $2 rows instead of 1 (the target changed since the comparison?). Nothing was changed: compare again.":
    "Un'istruzione su $1 ha modificato $2 righe invece di 1 (la destinazione è cambiata dopo il confronto?). Non è stato modificato nulla: confronta di nuovo.",
  "Updating a sequence failed: $1. Nothing was changed.": "L'aggiornamento di una sequenza non è riuscito: $1. Non è stato modificato nulla.",
  "Its key column $1 is compared by value with the other table's, of another type: its values here must all be written the same way (dates as YYYY-MM-DD HH:MM:SS).":
    "La sua colonna della chiave $1 viene confrontata per valore con quella dell'altra tabella, di un altro tipo: qui i suoi valori devono essere scritti tutti allo stesso modo (le date come AAAA-MM-GG HH:MM:SS).",
  "Statement $1 failed: $2. Nothing was changed.":
    "L'istruzione $1 non è riuscita: $2. Non è stato modificato nulla.",
  "Statement $1 of $2 failed: $3. The $4 statement(s) before it were already applied (MySQL can't roll back DDL).":
    "L'istruzione $1 di $2 non è riuscita: $3. Le $4 istruzioni precedenti sono già state applicate (MySQL non può annullare il DDL).",
  "Row $1 failed: $2. Nothing was saved.":
    "La riga $1 non è riuscita: $2. Non è stato salvato nulla.",
  "A row $1 matched $2 rows instead of 1 (row changed or deleted meanwhile?). Nothing was saved.":
    "La riga $1 corrisponde a $2 righe invece di 1 (modificata o eliminata nel frattempo?). Non è stato salvato nulla.",
  "Lines $1–$2: $3. Nothing was imported.":
    "Righe $1–$2: $3. Non è stato importato nulla.",
  "SSH host key for $1 has CHANGED (expected $2, got $3). Refusing to connect: this could be a man-in-the-middle attack.":
    "La chiave host SSH di $1 è CAMBIATA (attesa $2, ricevuta $3). Connessione rifiutata: potrebbe essere un attacco man-in-the-middle.",
  "SSH authentication failed for $1":
    "Autenticazione SSH non riuscita per $1",
  "None of the SSH agent's keys was accepted for $1":
    "Nessuna chiave dell'agente SSH è stata accettata per $1",
  "The jump host can't reach the SSH server $1 ($2)":
    "L'host intermedio non riesce a raggiungere il server SSH $1 ($2)",
  "The SSH key $1 is protected by a passphrase: enter it in \"Key passphrase\"":
    "La chiave SSH $1 è protetta da una passphrase: inseriscila in «Passphrase della chiave»",
  "Can't decrypt the SSH key $1: wrong passphrase? ($2)":
    "Impossibile decifrare la chiave SSH $1: passphrase errata? ($2)",
  "Can't read the SSH key $1: $2":
    "Impossibile leggere la chiave SSH $1: $2",
  "SSH key: $1":
    "Chiave SSH: $1",
  "Can't read the client certificate $1: $2":
    "Impossibile leggere il certificato client $1: $2",
  "Can't read the client key $1: $2":
    "Impossibile leggere la chiave client $1: $2",
  "$1 isn't a PEM certificate (-----BEGIN CERTIFICATE-----)":
    "$1 non è un certificato PEM (-----BEGIN CERTIFICATE-----)",
  "$1 isn't a PEM private key (PKCS#8, RSA or EC)":
    "$1 non è una chiave privata PEM (PKCS#8, RSA o EC)",
  "The client key $1 is protected by a passphrase, which RustGrip can't use. Save a copy without it ($2) and keep that file private.":
    "La chiave client $1 è protetta da una passphrase, che RustGrip non può usare. Salvane una copia senza passphrase ($2) e tieni privato quel file.",
  "The server rejected the client certificate ($1)":
    "Il server ha rifiutato il certificato client ($1)",
  "CSV: $1":
    "CSV: $1",
  "The key is now a $1, not a $2":
    "La chiave ora è di tipo $1, non $2",
  "A key named \"$1\" already exists":
    "Esiste già una chiave di nome «$1»",
  "Unknown key type: $1":
    "Tipo di chiave sconosciuto: $1",
  "Invalid stream id: $1":
    "Id di stream non valido: $1",
  "\"$1\" isn't a number":
    "«$1» non è un numero",
  "\"$1\" isn't a valid host name":
    "«$1» non è un nome host valido",
  "Can't read the CA certificate $1: $2":
    "Impossibile leggere il certificato CA $1: $2",
  "Invalid CA certificate $1: $2":
    "Certificato CA non valido $1: $2",
  "Can't read the client certificate: $1":
    "Impossibile leggere il certificato client: $1",
  "Connection lost: $1. The console reconnects on the next command (SELECT, MULTI and the other session state start over).":
    "Connessione persa: $1. La console si riconnette al comando successivo (SELECT, MULTI e il resto dello stato della sessione ripartono da zero).",
  "Statement $1 failed: $2":
    "L'istruzione $1 non è riuscita: $2",
  "Can't reach the MongoDB server: $1":
    "Impossibile raggiungere il server MongoDB: $1",
  "Can't reach the MongoDB server ($1)":
    "Impossibile raggiungere il server MongoDB ($1)",
  "Authentication failed: $1":
    "Autenticazione non riuscita: $1",
  "Invalid database name: $1":
    "Nome di database non valido: $1",
  "Invalid port in the URI: $1":
    "Porta non valida nell'URI: $1",
  "Line $1, column $2: $3":
    "Riga $1, colonna $2: $3",
  "$1() isn't supported (the console isn't a JavaScript shell)":
    "$1() non è supportato (la console non è una shell JavaScript)",
  "$1() isn't supported in the console":
    "$1() non è supportato nella console",
  "SQLite over SSH: the sqlite3 process on the server ended ($1). The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite via SSH: il processo sqlite3 sul server è terminato ($1). La sessione verrà riaperta alla query successiva: una transazione aperta è stata annullata, e le tabelle temporanee, i database collegati con ATTACH e le impostazioni PRAGMA sono andati persi.",
  "SQLite over SSH: the SSH connection was lost ($1). The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite via SSH: la connessione SSH è stata persa ($1). La sessione verrà riaperta alla query successiva: una transazione aperta è stata annullata, e le tabelle temporanee, i database collegati con ATTACH e le impostazioni PRAGMA sono andati persi.",
  "SQLite over SSH: the connection or the server's sqlite3 process was lost. The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite via SSH: la connessione o il processo sqlite3 del server è stato perso. La sessione verrà riaperta alla query successiva: una transazione aperta è stata annullata, e le tabelle temporanee, i database collegati con ATTACH e le impostazioni PRAGMA sono andati persi.",
  "The sqlite3 command-line tool isn't installed on the server (or isn't in the PATH of $1). PHP's pdo_sqlite doesn't include it. Install it (Debian / Ubuntu: sudo apt install sqlite3, RHEL / Fedora: sudo dnf install sqlite, Alpine: apk add sqlite), or give the path of a sqlite3 binary in \"sqlite3 binary\".":
    "Lo strumento da riga di comando sqlite3 non è installato sul server (o non è nel PATH di $1). Il pdo_sqlite di PHP non lo include. Installalo (Debian / Ubuntu: sudo apt install sqlite3, RHEL / Fedora: sudo dnf install sqlite, Alpine: apk add sqlite), oppure indica il percorso di un binario sqlite3 in «Binario sqlite3».",
  "$1 wasn't found on the server (or isn't executable by $2)":
    "$1 non è stato trovato sul server (o non è eseguibile da $2)",
  "sqlite3 $1 on the server is too old: RustGrip needs $2 or later (install a newer sqlite3, or give the path of one in \"sqlite3 binary\")":
    "sqlite3 $1 sul server è troppo vecchio: RustGrip richiede la versione $2 o successiva (installa un sqlite3 più recente, oppure indicane il percorso in «Binario sqlite3»)",
  "$1 is a folder on the server, not a database file":
    "$1 è una cartella sul server, non un file di database",
  "$1 doesn't exist on the server. Check the path, or tick \"Create the database file if it doesn't exist\" to start a new database there.":
    "$1 non esiste sul server. Controlla il percorso, oppure seleziona «Crea il file di database se non esiste» per creare lì un nuovo database.",
  "$1 doesn't exist, and $2 can't create it: the folder $3 isn't writable":
    "$1 non esiste, e $2 non può crearlo: la cartella $3 non è scrivibile",
  "$1 isn't readable by $2 (check its owner and permissions with ls -l on the server)":
    "$1 non è leggibile da $2 (controlla proprietario e permessi con ls -l sul server)",
  "Can't read $1 as a SQLite database: $2":
    "Impossibile leggere $1 come database SQLite: $2",
  "Couldn't start sqlite3 on the server: $1":
    "Impossibile avviare sqlite3 sul server: $1",
  "No answer from the SSH server $1 within $2 s":
    "Nessuna risposta dal server SSH $1 entro $2 s",
  "$1: another process (the application?) kept the database locked for more than $2 s. Try again.":
    "$1: un altro processo (l'applicazione?) ha tenuto il database bloccato per più di $2 s. Riprova.",
  "No value for parameter ?$1":
    "Nessun valore per il parametro ?$1",
  "Can't rebuild this table: its SQL couldn't be read ($1)":
    "Impossibile ricostruire questa tabella: non è stato possibile leggerne l'SQL ($1)",
  "Unknown column \"$1\"":
    "Colonna «$1» sconosciuta",
  "\"$1\" is a generated column: its definition can't be changed here":
    "«$1» è una colonna generata: la sua definizione non può essere modificata qui",
  "The generated column \"$1\" uses the dropped column \"$2\"":
    "La colonna generata «$1» usa la colonna eliminata «$2»",
  "The primary key uses the dropped column \"$1\"":
    "La chiave primaria usa la colonna eliminata «$1»",
  "Column \"$1\" appears twice in the rebuilt table":
    "La colonna «$1» compare due volte nella tabella ricostruita",
  "Couldn't find the relation $1 → $2 in the table's SQL":
    "Relazione $1 → $2 non trovata nell'SQL della tabella",
  "Couldn't find the UNIQUE constraint of $1 in the table's SQL":
    "Vincolo UNIQUE di $1 non trovato nell'SQL della tabella",
  "Unsupported foreign key action: $1":
    "Azione di chiave esterna non supportata: $1",
  "Invalid default $1: $2":
    "Valore predefinito non valido $1: $2",
  "Foreign key violations: $1. Nothing was changed.":
    "Violazioni di chiave esterna: $1. Non è stato modificato nulla.",
  "The view \"$1\" would break: $2. Nothing was changed.":
    "La vista «$1» non funzionerebbe più: $2. Non è stato modificato nulla.",
  "A CHECK of \"$1\" uses the dropped column \"$2\": it goes away with it":
    "Un CHECK di «$1» usa la colonna eliminata «$2»: viene rimosso con essa",
  "The constraint $1 uses the dropped column \"$2\": it goes away with it":
    "Il vincolo $1 usa la colonna eliminata «$2»: viene rimosso con essa",
  "Index \"$1\" uses the dropped column \"$2\": it won't be recreated":
    "L'indice «$1» usa la colonna eliminata «$2»: non verrà ricreato",
  "Trigger \"$1\" mentions the dropped column \"$2\": it won't be recreated":
    "Il trigger «$1» menziona la colonna eliminata «$2»: non verrà ricreato",
  // Test of a SQLite over SSH connection
  "SQLite $1 over SSH": "SQLite $1 via SSH",
  "sqlite3 $1 over SSH": "sqlite3 $1 via SSH",
  " doesn't exist yet: it will be created when you connect": " non esiste ancora: verrà creato alla connessione",
  " · WAL mode (its -wal and -shm files sit next to it)": " · modalità WAL (i suoi file -wal e -shm si trovano accanto)",
  " · read-only: the file isn't writable by $1": " · sola lettura: il file non è scrivibile da $1",
  " · read-only: its folder isn't writable by $1 (SQLite writes its journal / WAL files next to the database)": " · sola lettura: la sua cartella non è scrivibile da $1 (SQLite scrive i file di journal / WAL accanto al database)",
};
