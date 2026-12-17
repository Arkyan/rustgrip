/** Messages of the Rust side (src/i18n.ts, translateBackend): the exact ones, then the patterns,
 *  whose key is the English text with $1, $2... for the parts the pattern captures. */
export default {
  // MongoDB
  "This is a MongoDB connection: SQL features don't apply to it": "C'est une connexion MongoDB : les fonctions SQL ne s'y appliquent pas",
  "This isn't a MongoDB connection": "Ce n'est pas une connexion MongoDB",
  "MongoDB connections don't open SQL sessions": "Les connexions MongoDB n'ouvrent pas de session SQL",
  "The document changed meanwhile: reload it and edit it again": "Le document a été modifié entre-temps : rechargez-le et modifiez-le à nouveau",
  "The document no longer exists": "Le document n'existe plus",
  "The document has no _id": "Le document n'a pas de _id",
  "The _id of a document can't change: insert a copy with the new _id and delete this one":
    "Le _id d'un document ne peut pas changer : insérez une copie avec le nouveau _id et supprimez celui-ci",
  "The _id index can't be dropped": "L'index _id ne peut pas être supprimé",
  "An index needs at least one key": "Un index a besoin d'au moins une clé",
  "Stopped: the operation was killed on the server": "Arrêté : l'opération a été tuée sur le serveur",
  "These results are no longer available: run the statement again": "Ces résultats ne sont plus disponibles : exécutez à nouveau l'instruction",
  "Invalid MongoDB URI": "URI MongoDB invalide",
  "Set the CA file and the client certificate in the TLS fields, not in the URI": "Indiquez le fichier d'autorité et le certificat client dans les champs TLS, pas dans l'URI",
  "Proxy options of the URI aren't supported (use an SSH tunnel)": "Les options de proxy de l'URI ne sont pas prises en charge (utilisez un tunnel SSH)",
  "A mongodb+srv:// URI can't go through an SSH tunnel: give one server's host and port instead":
    "Une URI mongodb+srv:// ne peut pas passer par un tunnel SSH : indiquez plutôt l'hôte et le port d'un serveur",
  // Redis
  "Timed out connecting to Redis (a server that only accepts TLS does this when TLS is off)":
    "Délai dépassé pour se connecter à Redis (c'est ce que fait un serveur qui n'accepte que TLS quand TLS est désactivé)",
  "The Redis database is a number (0 to 15 on a default server)": "La base Redis est un numéro (0 à 15 sur un serveur par défaut)",
  "This is a Redis connection: SQL features don't apply to it": "C'est une connexion Redis : les fonctions SQL ne s'y appliquent pas",
  "This isn't a Redis connection": "Ce n'est pas une connexion Redis",
  "Redis connections don't open SQL sessions": "Les connexions Redis n'ouvrent pas de session SQL",
  "The key no longer exists": "La clé n'existe plus",
  "The key name can't be empty": "Le nom de la clé ne peut pas être vide",
  "The time to live must be more than 0": "La durée de vie doit être supérieure à 0",
  "The list changed meanwhile: refresh it and try again": "La liste a changé entre-temps : actualisez-la et réessayez",
  "The key changed meanwhile: refresh it and try again": "La clé a changé entre-temps : actualisez-la et réessayez",
  "A stream entry needs at least one field": "Une entrée de stream a besoin d'au moins un champ",
  "Invalid base64 value": "Valeur base64 invalide",
  "Unbalanced quotes in the command": "Guillemets non refermés dans la commande",
  "Stopped: the console's connection was closed (it reconnects on the next command)":
    "Arrêtée : la connexion de la console a été fermée (elle se reconnecte à la prochaine commande)",
  "SQLite over SSH needs the SSH server's settings": "SQLite via SSH a besoin des réglages du serveur SSH",
  "Query cancelled. Stopping a query ends the remote sqlite3 process: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings were reset. The next query starts a new one.":
    "Requête annulée. Arrêter une requête met fin au processus sqlite3 distant : une transaction ouverte a été annulée, et les tables temporaires, bases attachées (ATTACH) et réglages PRAGMA ont été réinitialisés. La prochaine requête en démarre un nouveau.",
  "The SSH server didn't run the sqlite3 launcher in time (20 s)": "Le serveur SSH n'a pas lancé sqlite3 à temps (20 s)",
  "Enter the path of the database file on the server": "Saisissez le chemin du fichier de base de données sur le serveur",
  "The path of the database file can't contain line breaks": "Le chemin du fichier de base de données ne peut pas contenir de saut de ligne",
  "The path names the home folder: add the database file's name": "Le chemin désigne le dossier personnel : ajoutez le nom du fichier de base de données",
  "Only ~/ (your own home folder) is understood in the path: write the full path instead":
    "Seul ~/ (votre propre dossier personnel) est compris dans le chemin : écrivez plutôt le chemin complet",
  "The path names a folder: add the database file's name": "Le chemin désigne un dossier : ajoutez le nom du fichier de base de données",
  "SQL sent over SSH can't contain NUL characters": "Le SQL envoyé via SSH ne peut pas contenir de caractère NUL",
  "sqlite3 dot-commands (.tables, .schema...) aren't available here: use SQL (e.g. SELECT name FROM sqlite_master)":
    "Les commandes point de sqlite3 (.tables, .schema...) ne sont pas disponibles ici : utilisez du SQL (par ex. SELECT name FROM sqlite_master)",
  "Not connected": "Non connecté",
  "Unknown connection": "Connexion inconnue",
  "No SQLite file selected": "Aucun fichier SQLite choisi",
  "Virtual tables can't be rebuilt": "Les tables virtuelles ne peuvent pas être reconstruites",
  "Can't rebuild this table: no column is left to copy": "Impossible de reconstruire cette table : il ne reste aucune colonne à copier",
  "Table rebuilds are for SQLite": "La reconstruction de table est réservée à SQLite",
  "The primary key index can't be dropped from here.": "L'index de clé primaire ne peut pas être supprimé ici.",
  "Cannot target a row without a primary key": "Impossible de cibler une ligne sans clé primaire",
  "RustGrip only reads and writes files chosen in its file dialogs":
    "RustGrip ne lit et n'écrit que les fichiers choisis dans ses boîtes de dialogue",
  "File is larger than 50 MB": "Le fichier dépasse 50 Mo",
  "The file isn't UTF-8 text": "Le fichier n'est pas du texte UTF-8",
  "Export path must be absolute": "Le chemin d'export doit être absolu",
  "Map at least one CSV column to a table column": "Associez au moins une colonne du CSV à une colonne de la table",
  "The delimiter must be a single character": "Le séparateur doit être un seul caractère",
  "No such table or view": "Table ou vue introuvable",
  "Folder name can't be empty": "Le nom du dossier ne peut pas être vide",
  "No SSH agent is running: start the OpenSSH Authentication Agent service or Pageant":
    "Aucun agent SSH ne tourne : démarrez le service « Agent d'authentification OpenSSH » ou Pageant",
  "No SSH agent is running: SSH_AUTH_SOCK doesn't lead to one": "Aucun agent SSH ne tourne : SSH_AUTH_SOCK ne mène à aucun agent",
  "No SSH agent found: SSH_AUTH_SOCK isn't set": "Aucun agent SSH trouvé : SSH_AUTH_SOCK n'est pas défini",
  "The SSH agent holds no keys: add one with ssh-add": "L'agent SSH ne contient aucune clé : ajoutez-en une avec ssh-add",
  "This result is no longer open: run the query again to get more rows":
    "Ce résultat n'est plus ouvert : relancez la requête pour obtenir plus de lignes",
  "The query stopped unexpectedly": "La requête s'est arrêtée de façon inattendue",
  "Query cancelled": "Requête annulée",
  "Nothing to explain: put the cursor on a statement": "Rien à expliquer : placez le curseur sur une instruction",
  "Explain works on one statement: put the cursor on it or select only that statement":
    "Expliquer fonctionne sur une seule instruction : placez le curseur dessus ou ne sélectionnez qu'elle",
  "SQLite has no EXPLAIN ANALYZE: use Explain without Analyze": "SQLite n'a pas d'EXPLAIN ANALYZE : utilisez Expliquer sans Analyser",
  "Analyze runs the statement, and MySQL / MariaDB can't always undo a write (MyISAM tables, implicit commits): only SELECT statements are analyzed there. Use Explain without Analyze for this one.":
    "Analyser exécute l'instruction, et MySQL / MariaDB ne peuvent pas toujours annuler une écriture (tables MyISAM, validations implicites) : seules les instructions SELECT y sont analysées. Utilisez Expliquer sans Analyser pour celle-ci.",
  "A client certificate needs its private key: choose the client key too":
    "Un certificat client a besoin de sa clé privée : choisissez aussi la clé client",
  "A client key needs its certificate: choose the client certificate too":
    "Une clé client a besoin de son certificat : choisissez aussi le certificat client",
  "The client key doesn't match the client certificate": "La clé client ne correspond pas au certificat client",
  "The client key's type isn't supported (use RSA, ECDSA or Ed25519)": "Ce type de clé client n'est pas pris en charge (utilisez RSA, ECDSA ou Ed25519)",
  '"Verify full" can\'t check the host name through an SSH tunnel (the server is reached as 127.0.0.1). Use "Verify CA": the tunnel already encrypts the traffic up to the SSH server.':
    "« Vérifier certificat + nom d'hôte » ne peut pas vérifier le nom d'hôte à travers un tunnel SSH (le serveur est joint en 127.0.0.1). Choisissez « vérifier le certificat » : le tunnel chiffre déjà le trafic jusqu'au serveur SSH.",
  // Console transactions
  "The transaction had failed (an error aborted it), so it was rolled back: nothing was committed":
    "La transaction avait échoué (une erreur l'a interrompue), elle a donc été annulée : rien n'a été validé",
  "The console's transaction failed (an error aborted it): roll it back before saving":
    "La transaction de la console a échoué (une erreur l'a interrompue) : annulez-la avant d'enregistrer",
  // Query parameters
  "A value contains a NUL character (\\0), which Postgres text can't hold":
    "Une valeur contient un caractère NUL (\\0), que le texte de Postgres ne peut pas contenir",
  // Data compare
  "Comparison cancelled": "Comparaison annulée",
  "Pick the key columns that match the rows of both tables": "Choisissez les colonnes de clé qui apparient les lignes des deux tables",
  "This comparison is no longer available: compare again": "Cette comparaison n'est plus disponible : comparez à nouveau",
  "The tables of one sync script must all be on the same target connection": "Les tables d'un script de synchronisation doivent toutes être sur la même connexion cible",

  // Patterns
  // Data compare
  "The key isn't unique in the source table $1: two rows have the same key. Pick other key columns.":
    "La clé n'est pas unique dans la table source $1 : deux lignes ont la même clé. Choisissez d'autres colonnes de clé.",
  "The key isn't unique in the target table $1: two rows have the same key. Pick other key columns.":
    "La clé n'est pas unique dans la table cible $1 : deux lignes ont la même clé. Choisissez d'autres colonnes de clé.",
  "The rows of the source table $1 didn't come in key order, so they can't be compared.":
    "Les lignes de la table source $1 ne sont pas venues dans l'ordre de la clé : elles ne peuvent pas être comparées.",
  "The rows of the target table $1 didn't come in key order, so they can't be compared.":
    "Les lignes de la table cible $1 ne sont pas venues dans l'ordre de la clé : elles ne peuvent pas être comparées.",
  "The key column $1 isn't in both tables": "La colonne de clé $1 n'est pas dans les deux tables",
  "Table $1 not found": "Table $1 introuvable",
  "Not every differing row of $1 was kept: save the full script to a file instead":
    "Toutes les lignes différentes de $1 n'ont pas été gardées : enregistrez plutôt le script complet dans un fichier",
  "A statement on $1 changed $2 rows instead of 1 (the target changed since the comparison?). Nothing was changed: compare again.":
    "Une instruction sur $1 a modifié $2 lignes au lieu d'une (la cible a changé depuis la comparaison ?). Rien n'a été modifié : comparez à nouveau.",
  "Updating a sequence failed: $1. Nothing was changed.": "La mise à jour d'une séquence a échoué : $1. Rien n'a été modifié.",
  "Its key column $1 is compared by value with the other table's, of another type: its values here must all be written the same way (dates as YYYY-MM-DD HH:MM:SS).":
    "Sa colonne de clé $1 est comparée par valeur à celle de l'autre table, d'un autre type : ses valeurs doivent toutes y être écrites de la même façon (les dates en AAAA-MM-JJ HH:MM:SS).",
  "Statement $1 failed: $2. Nothing was changed.":
    "L'instruction $1 a échoué : $2. Rien n'a été modifié.",
  "Statement $1 of $2 failed: $3. The $4 statement(s) before it were already applied (MySQL can't roll back DDL).":
    "L'instruction $1 sur $2 a échoué : $3. Les $4 instruction(s) précédente(s) sont déjà appliquées (MySQL ne peut pas annuler du DDL).",
  "Row $1 failed: $2. Nothing was saved.":
    "La ligne $1 a échoué : $2. Rien n'a été enregistré.",
  "A row $1 matched $2 rows instead of 1 (row changed or deleted meanwhile?). Nothing was saved.":
    "La ligne $1 correspond à $2 lignes au lieu d'une (modifiée ou supprimée entre-temps ?). Rien n'a été enregistré.",
  "Lines $1–$2: $3. Nothing was imported.":
    "Lignes $1–$2 : $3. Rien n'a été importé.",
  "SSH host key for $1 has CHANGED (expected $2, got $3). Refusing to connect: this could be a man-in-the-middle attack.":
    "La clé d'hôte SSH de $1 a CHANGÉ (attendue $2, reçue $3). Connexion refusée : il pourrait s'agir d'une attaque de l'homme du milieu.",
  "SSH authentication failed for $1":
    "Échec de l'authentification SSH pour $1",
  "None of the SSH agent's keys was accepted for $1":
    "Aucune clé de l'agent SSH n'a été acceptée pour $1",
  "The jump host can't reach the SSH server $1 ($2)":
    "L'hôte de rebond ne peut pas joindre le serveur SSH $1 ($2)",
  "The SSH key $1 is protected by a passphrase: enter it in \"Key passphrase\"":
    "La clé SSH $1 est protégée par une phrase de passe : saisissez-la dans « Phrase de passe de la clé »",
  "Can't decrypt the SSH key $1: wrong passphrase? ($2)":
    "Impossible de déchiffrer la clé SSH $1 : phrase de passe incorrecte ? ($2)",
  "Can't read the SSH key $1: $2":
    "Impossible de lire la clé SSH $1 : $2",
  "SSH key: $1":
    "Clé SSH : $1",
  "Can't read the client certificate $1: $2":
    "Impossible de lire le certificat client $1 : $2",
  "Can't read the client key $1: $2":
    "Impossible de lire la clé client $1 : $2",
  "$1 isn't a PEM certificate (-----BEGIN CERTIFICATE-----)":
    "$1 n'est pas un certificat PEM (-----BEGIN CERTIFICATE-----)",
  "$1 isn't a PEM private key (PKCS#8, RSA or EC)":
    "$1 n'est pas une clé privée PEM (PKCS#8, RSA ou EC)",
  "The client key $1 is protected by a passphrase, which RustGrip can't use. Save a copy without it ($2) and keep that file private.":
    "La clé client $1 est protégée par une phrase de passe, que RustGrip ne sait pas utiliser. Enregistrez-en une copie sans phrase de passe ($2) et gardez ce fichier privé.",
  "The server rejected the client certificate ($1)":
    "Le serveur a refusé le certificat client ($1)",
  "CSV: $1":
    "CSV : $1",
  "The key is now a $1, not a $2":
    "La clé est maintenant de type $1, pas $2",
  "A key named \"$1\" already exists":
    "Une clé nommée « $1 » existe déjà",
  "Unknown key type: $1":
    "Type de clé inconnu : $1",
  "Invalid stream id: $1":
    "Id de stream invalide : $1",
  "\"$1\" isn't a number":
    "« $1 » n'est pas un nombre",
  "\"$1\" isn't a valid host name":
    "« $1 » n'est pas un nom d'hôte valide",
  "Can't read the CA certificate $1: $2":
    "Impossible de lire le certificat d'autorité $1 : $2",
  "Invalid CA certificate $1: $2":
    "Certificat d'autorité invalide $1 : $2",
  "Can't read the client certificate: $1":
    "Impossible de lire le certificat client : $1",
  "Connection lost: $1. The console reconnects on the next command (SELECT, MULTI and the other session state start over).":
    "Connexion perdue : $1. La console se reconnecte à la prochaine commande (SELECT, MULTI et le reste de l'état de session repartent de zéro).",
  "Statement $1 failed: $2":
    "L'instruction $1 a échoué : $2",
  "Can't reach the MongoDB server: $1":
    "Impossible de joindre le serveur MongoDB : $1",
  "Can't reach the MongoDB server ($1)":
    "Impossible de joindre le serveur MongoDB ($1)",
  "Authentication failed: $1":
    "Échec de l'authentification : $1",
  "Invalid database name: $1":
    "Nom de base invalide : $1",
  "Invalid port in the URI: $1":
    "Port invalide dans l'URI : $1",
  "Line $1, column $2: $3":
    "Ligne $1, colonne $2 : $3",
  "$1() isn't supported (the console isn't a JavaScript shell)":
    "$1() n'est pas pris en charge (la console n'est pas un shell JavaScript)",
  "$1() isn't supported in the console":
    "$1() n'est pas pris en charge dans la console",
  "SQLite over SSH: the sqlite3 process on the server ended ($1). The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite via SSH : le processus sqlite3 du serveur s'est arrêté ($1). La session sera rouverte à la prochaine requête : une transaction ouverte a été annulée, et les tables temporaires, bases attachées (ATTACH) et réglages PRAGMA sont perdus.",
  "SQLite over SSH: the SSH connection was lost ($1). The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite via SSH : la connexion SSH a été perdue ($1). La session sera rouverte à la prochaine requête : une transaction ouverte a été annulée, et les tables temporaires, bases attachées (ATTACH) et réglages PRAGMA sont perdus.",
  "SQLite over SSH: the connection or the server's sqlite3 process was lost. The session will be reopened on the next query: an open transaction was rolled back, and temporary tables, ATTACHed databases and PRAGMA settings are gone.":
    "SQLite via SSH : la connexion ou le processus sqlite3 du serveur a été perdu. La session sera rouverte à la prochaine requête : une transaction ouverte a été annulée, et les tables temporaires, bases attachées (ATTACH) et réglages PRAGMA sont perdus.",
  "The sqlite3 command-line tool isn't installed on the server (or isn't in the PATH of $1). PHP's pdo_sqlite doesn't include it. Install it (Debian / Ubuntu: sudo apt install sqlite3, RHEL / Fedora: sudo dnf install sqlite, Alpine: apk add sqlite), or give the path of a sqlite3 binary in \"sqlite3 binary\".":
    "L'outil en ligne de commande sqlite3 n'est pas installé sur le serveur (ou n'est pas dans le PATH de $1). Le pdo_sqlite de PHP ne le contient pas. Installez-le (Debian / Ubuntu : sudo apt install sqlite3, RHEL / Fedora : sudo dnf install sqlite, Alpine : apk add sqlite), ou indiquez le chemin d'un binaire sqlite3 dans « Binaire sqlite3 ».",
  "$1 wasn't found on the server (or isn't executable by $2)":
    "$1 est introuvable sur le serveur (ou n'est pas exécutable par $2)",
  "sqlite3 $1 on the server is too old: RustGrip needs $2 or later (install a newer sqlite3, or give the path of one in \"sqlite3 binary\")":
    "sqlite3 $1 sur le serveur est trop ancien : RustGrip a besoin de la version $2 ou plus récente (installez un sqlite3 plus récent, ou indiquez le chemin d'un autre dans « Binaire sqlite3 »)",
  "$1 is a folder on the server, not a database file":
    "$1 est un dossier sur le serveur, pas un fichier de base de données",
  "$1 doesn't exist on the server. Check the path, or tick \"Create the database file if it doesn't exist\" to start a new database there.":
    "$1 n'existe pas sur le serveur. Vérifiez le chemin, ou cochez « Créer le fichier de base de données s'il n'existe pas » pour y démarrer une nouvelle base.",
  "$1 doesn't exist, and $2 can't create it: the folder $3 isn't writable":
    "$1 n'existe pas, et $2 ne peut pas le créer : le dossier $3 n'est pas accessible en écriture",
  "$1 isn't readable by $2 (check its owner and permissions with ls -l on the server)":
    "$1 n'est pas lisible par $2 (vérifiez son propriétaire et ses droits avec ls -l sur le serveur)",
  "Can't read $1 as a SQLite database: $2":
    "Impossible de lire $1 comme une base SQLite : $2",
  "Couldn't start sqlite3 on the server: $1":
    "Impossible de lancer sqlite3 sur le serveur : $1",
  "No answer from the SSH server $1 within $2 s":
    "Pas de réponse du serveur SSH $1 en $2 s",
  "$1: another process (the application?) kept the database locked for more than $2 s. Try again.":
    "$1 : un autre processus (l'application ?) a gardé la base verrouillée plus de $2 s. Réessayez.",
  "No value for parameter ?$1":
    "Aucune valeur pour le paramètre ?$1",
  "Can't rebuild this table: its SQL couldn't be read ($1)":
    "Impossible de reconstruire cette table : son SQL n'a pas pu être lu ($1)",
  "Unknown column \"$1\"":
    "Colonne « $1 » inconnue",
  "\"$1\" is a generated column: its definition can't be changed here":
    "« $1 » est une colonne générée : sa définition ne peut pas être modifiée ici",
  "The generated column \"$1\" uses the dropped column \"$2\"":
    "La colonne générée « $1 » utilise la colonne supprimée « $2 »",
  "The primary key uses the dropped column \"$1\"":
    "La clé primaire utilise la colonne supprimée « $1 »",
  "Column \"$1\" appears twice in the rebuilt table":
    "La colonne « $1 » apparaît deux fois dans la table reconstruite",
  "Couldn't find the relation $1 → $2 in the table's SQL":
    "Relation $1 → $2 introuvable dans le SQL de la table",
  "Couldn't find the UNIQUE constraint of $1 in the table's SQL":
    "Contrainte UNIQUE de $1 introuvable dans le SQL de la table",
  "Unsupported foreign key action: $1":
    "Action de clé étrangère non prise en charge : $1",
  "Invalid default $1: $2":
    "Valeur par défaut invalide $1 : $2",
  "Foreign key violations: $1. Nothing was changed.":
    "Violations de clé étrangère : $1. Rien n'a été modifié.",
  "The view \"$1\" would break: $2. Nothing was changed.":
    "La vue « $1 » ne fonctionnerait plus : $2. Rien n'a été modifié.",
  "A CHECK of \"$1\" uses the dropped column \"$2\": it goes away with it":
    "Un CHECK de « $1 » utilise la colonne supprimée « $2 » : il disparaît avec elle",
  "The constraint $1 uses the dropped column \"$2\": it goes away with it":
    "La contrainte $1 utilise la colonne supprimée « $2 » : elle disparaît avec elle",
  "Index \"$1\" uses the dropped column \"$2\": it won't be recreated":
    "L'index « $1 » utilise la colonne supprimée « $2 » : il ne sera pas recréé",
  "Trigger \"$1\" mentions the dropped column \"$2\": it won't be recreated":
    "Le déclencheur « $1 » mentionne la colonne supprimée « $2 » : il ne sera pas recréé",
  // Test of a SQLite over SSH connection
  "SQLite $1 over SSH": "SQLite $1 via SSH",
  "sqlite3 $1 over SSH": "sqlite3 $1 via SSH",
  " doesn't exist yet: it will be created when you connect": " n'existe pas encore : il sera créé à la connexion",
  " · WAL mode (its -wal and -shm files sit next to it)": " · mode WAL (ses fichiers -wal et -shm sont à côté)",
  " · read-only: the file isn't writable by $1": " · lecture seule : le fichier n'est pas accessible en écriture pour $1",
  " · read-only: its folder isn't writable by $1 (SQLite writes its journal / WAL files next to the database)": " · lecture seule : son dossier n'est pas accessible en écriture pour $1 (SQLite écrit ses fichiers de journal / WAL à côté de la base)",
};
