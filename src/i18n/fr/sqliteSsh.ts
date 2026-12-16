/** SQLite over SSH: a database file on a server, opened with its sqlite3 (connection dialog). */
export default {
  "Where the database file is": "Emplacement du fichier de base de données",
  "Local file": "Fichier local",
  "On a server, over SSH": "Sur un serveur, via SSH",
  "Database file on the server": "Fichier de base de données sur le serveur",
  "(absolute, or relative to the SSH user's home)": "(absolu, ou relatif au dossier personnel de l'utilisateur SSH)",
  "sqlite3 binary": "Binaire sqlite3",
  "The server's sqlite3 command-line tool (3.28 or later) runs the queries: the file is never copied.":
    "L'outil en ligne de commande sqlite3 du serveur (3.28 ou plus récent) exécute les requêtes : le fichier n'est jamais copié.",
  "Create the database file if it doesn't exist": "Créer le fichier de base de données s'il n'existe pas",
  "Queries run in the server's sqlite3 (sudo apt install sqlite3 if it's missing). Writing needs write access to the file and to its folder (journal, -wal and -shm files sit next to the database). Other programs can keep using the database: a locked database is waited for up to 5 s.":
    "Les requêtes s'exécutent dans le sqlite3 du serveur (sudo apt install sqlite3 s'il manque). Écrire demande le droit d'écriture sur le fichier et sur son dossier (les fichiers de journal, -wal et -shm sont à côté de la base). D'autres programmes peuvent continuer à utiliser la base : une base verrouillée est attendue jusqu'à 5 s.",
  "SSH server": "Serveur SSH",
};
