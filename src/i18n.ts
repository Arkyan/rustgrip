import { useSyncExternalStore } from "react";

/** UI language. English text is the key: `t("New connection")` looks it up in the French
 *  dictionary and falls back to the English when an entry is missing.
 *  `{name}` placeholders are filled from `vars`, in both languages. */
export type Lang = "en" | "fr";

export const LANGS: { id: Lang; label: string }[] = [
  { id: "en", label: "English" },
  { id: "fr", label: "Français" },
];

const KEY = "rustgrip.lang";

/** French entries, one file per area of the app (src/i18n/fr/*.ts), merged here. */
const fr: Record<string, string> = Object.assign(
  {},
  ...Object.values(import.meta.glob<Record<string, string>>("./i18n/fr/*.ts", { eager: true, import: "default" })),
);

function initial(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "en" || saved === "fr") return saved;
  } catch {
    /* no storage */
  }
  return typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("fr") ? "fr" : "en";
}

let lang: Lang = initial();
const listeners = new Set<() => void>();

export const getLang = () => lang;

/** Number / date formatting locale for the current language. */
export const locale = () => (lang === "fr" ? "fr-FR" : "en-US");

export function setLang(next: Lang, persist = true) {
  if (next === lang) return;
  lang = next;
  if (typeof document !== "undefined") document.documentElement.lang = next;
  if (persist) {
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* keeps the choice for this session */
    }
  }
  listeners.forEach((l) => l());
}

/** Re-renders the calling component (App: the whole tree) when the language changes. */
export function useLang(): Lang {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => lang,
  );
}

type Vars = Record<string, string | number>;

function fill(s: string, vars?: Vars) {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? fmt(vars[k]) : m));
}

const fmt = (v: string | number) => (typeof v === "number" ? v.toLocaleString(locale()) : v);

export function t(s: string, vars?: Vars): string {
  return fill(lang === "fr" ? (fr[s] ?? s) : s, vars);
}

/** Singular / plural by the language's rule (French: 0 and 1 are singular).
 *  `{n}` is the count: `tn(rows, "{n} row", "{n} rows")`. */
export function tn(n: number, one: string, other: string, vars?: Vars): string {
  const singular = lang === "fr" ? Math.abs(n) < 2 : n === 1;
  return t(singular ? one : other, { n, ...vars });
}

// ---- backend messages -------------------------------------------------------

/** Errors written by the Rust side, matched whole (with their variable parts) so
 *  they can be shown in French too. Database errors are passed through unchanged. */
const BACKEND: [RegExp, string][] = [
  [/^Statement (\d+) failed: ([\s\S]*)\. Nothing was changed\.$/, "L'instruction $1 a échoué : $2. Rien n'a été modifié."],
  [
    /^Statement (\d+) of (\d+) failed: ([\s\S]*)\. The (\d+) statement\(s\) before it were already applied \(MySQL can't roll back DDL\)\.$/,
    "L'instruction $1 sur $2 a échoué : $3. Les $4 instruction(s) précédente(s) sont déjà appliquées (MySQL ne peut pas annuler du DDL).",
  ],
  [/^Row (.+?) failed: ([\s\S]*)\. Nothing was saved\.$/, "La ligne $1 a échoué : $2. Rien n'a été enregistré."],
  [
    /^A row (.+?) matched (\d+) rows instead of 1 \(row changed or deleted meanwhile\?\)\. Nothing was saved\.$/,
    "La ligne $1 correspond à $2 lignes au lieu d'une (modifiée ou supprimée entre-temps ?). Rien n'a été enregistré.",
  ],
  [/^Lines (\d+)–(\d+): ([\s\S]*)\. Nothing was imported\.$/, "Lignes $1–$2 : $3. Rien n'a été importé."],
  [
    /^SSH host key for (.+?) has CHANGED \(expected (.+?), got (.+?)\)\. Refusing to connect: this could be a man-in-the-middle attack\.$/,
    "La clé d'hôte SSH de $1 a CHANGÉ (attendue $2, reçue $3). Connexion refusée : il pourrait s'agir d'une attaque de l'homme du milieu.",
  ],
  [/^SSH authentication failed for (.+)$/, "Échec de l'authentification SSH pour $1"],
  [/^None of the SSH agent's keys was accepted for (.+)$/, "Aucune clé de l'agent SSH n'a été acceptée pour $1"],
  [/^The jump host can't reach the SSH server (.+?) \(([\s\S]*)\)$/, "L'hôte de rebond ne peut pas joindre le serveur SSH $1 ($2)"],
  [
    /^The SSH key (.+) is protected by a passphrase: enter it in "Key passphrase"$/,
    "La clé SSH $1 est protégée par une phrase de passe : saisissez-la dans « Phrase de passe de la clé »",
  ],
  [/^Can't decrypt the SSH key (.+?): wrong passphrase\? \(([\s\S]*)\)$/, "Impossible de déchiffrer la clé SSH $1 : phrase de passe incorrecte ? ($2)"],
  [/^Can't read the SSH key (.+?): ([\s\S]*)$/, "Impossible de lire la clé SSH $1 : $2"],
  [/^SSH key: ([\s\S]*)$/, "Clé SSH : $1"],
  [/^Can't read the client certificate (.+?): ([\s\S]*)$/, "Impossible de lire le certificat client $1 : $2"],
  [/^Can't read the client key (.+?): ([\s\S]*)$/, "Impossible de lire la clé client $1 : $2"],
  [/^(.+) isn't a PEM certificate \(-----BEGIN CERTIFICATE-----\)$/, "$1 n'est pas un certificat PEM (-----BEGIN CERTIFICATE-----)"],
  [/^(.+) isn't a PEM private key \(PKCS#8, RSA or EC\)$/, "$1 n'est pas une clé privée PEM (PKCS#8, RSA ou EC)"],
  [
    /^The client key (.+) is protected by a passphrase, which RustGrip can't use\. Save a copy without it \((.+)\) and keep that file private\.$/,
    "La clé client $1 est protégée par une phrase de passe, que RustGrip ne sait pas utiliser. Enregistrez-en une copie sans phrase de passe ($2) et gardez ce fichier privé.",
  ],
  [/^The server rejected the client certificate \((\w+)\)$/, "Le serveur a refusé le certificat client ($1)"],
  [/^CSV: ([\s\S]*)$/, "CSV : $1"],
  // Redis
  [/^The key is now a (\S+), not a (\S+)$/, "La clé est maintenant de type $1, pas $2"],
  [/^A key named "([\s\S]*)" already exists$/, "Une clé nommée « $1 » existe déjà"],
  [/^Unknown key type: (.+)$/, "Type de clé inconnu : $1"],
  [/^Invalid stream id: (.+)$/, "Id de stream invalide : $1"],
  [/^"(.+)" isn't a number$/, "« $1 » n'est pas un nombre"],
  [/^"(.+)" isn't a valid host name$/, "« $1 » n'est pas un nom d'hôte valide"],
  [/^Can't read the CA certificate (.+?): ([\s\S]*)$/, "Impossible de lire le certificat d'autorité $1 : $2"],
  [/^Invalid CA certificate (.+?): ([\s\S]*)$/, "Certificat d'autorité invalide $1 : $2"],
  [/^Can't read the client certificate: ([\s\S]*)$/, "Impossible de lire le certificat client : $1"],
  [
    /^Connection lost: ([\s\S]*)\. The console reconnects on the next command \(SELECT, MULTI and the other session state start over\)\.$/,
    "Connexion perdue : $1. La console se reconnecte à la prochaine commande (SELECT, MULTI et le reste de l'état de session repartent de zéro).",
  ],
  [/^Statement (\d+) failed: ([\s\S]*)$/, "L'instruction $1 a échoué : $2"],
  // MongoDB
  [/^Can't reach the MongoDB server: ([\s\S]*)$/, "Impossible de joindre le serveur MongoDB : $1"],
  [/^Can't reach the MongoDB server \(([\s\S]*)\)$/, "Impossible de joindre le serveur MongoDB ($1)"],
  [/^Authentication failed: ([\s\S]*)$/, "Échec de l'authentification : $1"],
  [/^Invalid database name: (.+)$/, "Nom de base invalide : $1"],
  [/^Invalid port in the URI: (.+)$/, "Port invalide dans l'URI : $1"],
  [/^Line (\d+), column (\d+): ([\s\S]*)$/, "Ligne $1, colonne $2 : $3"],
  [/^(\S+)\(\) isn't supported \(the console isn't a JavaScript shell\)$/, "$1() n'est pas pris en charge (la console n'est pas un shell JavaScript)"],
  [/^(\S+)\(\) isn't supported in the console$/, "$1() n'est pas pris en charge dans la console"],
  // SQLite table rebuild
  [/^Can't rebuild this table: its SQL couldn't be read \(([\s\S]*)\)$/, "Impossible de reconstruire cette table : son SQL n'a pas pu être lu ($1)"],
  [/^Unknown column "(.+)"$/, "Colonne « $1 » inconnue"],
  [/^"(.+)" is a generated column: its definition can't be changed here$/, "« $1 » est une colonne générée : sa définition ne peut pas être modifiée ici"],
  [/^The generated column "(.+?)" uses the dropped column "(.+)"$/, "La colonne générée « $1 » utilise la colonne supprimée « $2 »"],
  [/^The primary key uses the dropped column "(.+)"$/, "La clé primaire utilise la colonne supprimée « $1 »"],
  [/^Column "(.+)" appears twice in the rebuilt table$/, "La colonne « $1 » apparaît deux fois dans la table reconstruite"],
  [/^Couldn't find the relation (.+?) → (.+) in the table's SQL$/, "Relation $1 → $2 introuvable dans le SQL de la table"],
  [/^Couldn't find the UNIQUE constraint of (.+) in the table's SQL$/, "Contrainte UNIQUE de $1 introuvable dans le SQL de la table"],
  [/^Unsupported foreign key action: (.+)$/, "Action de clé étrangère non prise en charge : $1"],
  [/^Invalid default ([\s\S]+?): (unclosed [\s\S]*)$/, "Valeur par défaut invalide $1 : $2"],
  [/^Foreign key violations: ([\s\S]*)\. Nothing was changed\.$/, "Violations de clé étrangère : $1. Rien n'a été modifié."],
  [/^The view "(.+?)" would break: ([\s\S]*)\. Nothing was changed\.$/, "La vue « $1 » ne fonctionnerait plus : $2. Rien n'a été modifié."],
  [/^A CHECK of "(.+?)" uses the dropped column "(.+)": it goes away with it$/, "Un CHECK de « $1 » utilise la colonne supprimée « $2 » : il disparaît avec elle"],
  [/^The constraint ([\s\S]+) uses the dropped column "(.+)": it goes away with it$/, "La contrainte $1 utilise la colonne supprimée « $2 » : elle disparaît avec elle"],
  [/^Index "(.+?)" uses the dropped column "(.+)": it won't be recreated$/, "L'index « $1 » utilise la colonne supprimée « $2 » : il ne sera pas recréé"],
  [/^Trigger "(.+?)" mentions the dropped column "(.+)": it won't be recreated$/, "Le déclencheur « $1 » mentionne la colonne supprimée « $2 » : il ne sera pas recréé"],
];

const BACKEND_EXACT: Record<string, string> = {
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
};

export function translateBackend(msg: string): string {
  if (lang !== "fr") return msg;
  if (msg in BACKEND_EXACT) return BACKEND_EXACT[msg];
  for (const [re, out] of BACKEND) if (re.test(msg)) return msg.replace(re, out);
  return msg;
}
