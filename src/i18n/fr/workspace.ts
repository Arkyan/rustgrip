/** Workspace (tabs, console toolbar, welcome), query history, CSV import, update banner,
 *  export / dump toasts, text-field context menu, editor completion. */
export default {
  // Tab menu, console toolbar
  "Close others": "Fermer les autres",
  "Close tabs to the right": "Fermer les onglets à droite",
  "Close all": "Tout fermer",
  Duplicate: "Dupliquer",
  "Show data": "Afficher les données",
  "Show structure": "Afficher la structure",
  "New console ({shortcut})": "Nouvelle console ({shortcut})",
  "Stop the running query ({shortcut})": "Arrêter la requête en cours ({shortcut})",
  "Run statement at cursor ({shortcut})": "Exécuter l'instruction sous le curseur ({shortcut})",
  "Run whole script ({shortcut})": "Exécuter tout le script ({shortcut})",
  "Run all": "Tout exécuter",
  "— no connection —": "— aucune connexion —",
  "— schema —": "— schéma —",
  "Query history ({shortcut})": "Historique des requêtes ({shortcut})",
  History: "Historique",
  "connecting…": "connexion…",

  // Welcome screen
  "Fast, native database client.": "Client de bases de données natif et rapide.",
  "run statement": "exécuter l'instruction",
  "run all": "tout exécuter",
  "new console": "nouvelle console",
  close: "fermer",

  // Query history
  "just now": "à l'instant",
  "{n} min ago": "il y a {n} min",
  "{n} h ago": "il y a {n} h",
  "Search query history": "Rechercher dans l'historique des requêtes",
  "This connection": "Cette connexion",
  "No matching query": "Aucune requête correspondante",
  "Queries you run will show up here": "Les requêtes que vous exécutez apparaîtront ici",
  "run {n}×": "exécutée {n}×",
  "Run ({shortcut})": "Exécuter ({shortcut})",
  "Remove from history": "Retirer de l'historique",
  navigate: "naviguer",
  "put in console": "insérer dans la console",
  run: "exécuter",
  "Clear the history of this connection?": "Effacer l'historique de cette connexion ?",
  "Clear the whole query history?": "Effacer tout l'historique des requêtes ?",
  Clear: "Effacer",

  // CSV import
  "Comma ,": "Virgule ,",
  "Semicolon ;": "Point-virgule ;",
  Tab: "Tabulation",
  "Pipe |": "Barre verticale |",
  "Imported {n} row into {table}": "{n} ligne importée dans {table}",
  "Imported {n} rows into {table}": "{n} lignes importées dans {table}",
  "Reading file…": "Lecture du fichier…",
  "Import into": "Importer dans",
  "First row is a header": "La première ligne est la ligne d'en-tête",
  "Empty = NULL": "Vide → NULL",
  "Column {n}": "Colonne {n}",
  "— skip —": "— ignorer —",
  "Column {name} is mapped twice.": "La colonne {name} est associée deux fois.",
  "All rows are inserted in one transaction: if one fails, nothing is imported.":
    "Toutes les lignes sont insérées dans une seule transaction : si l'une échoue, rien n'est importé.",
  "{n} of {total} columns mapped": "Colonnes associées : {n} sur {total}",
  Import: "Importer",

  // Update banner
  "RustGrip is up to date": "RustGrip est à jour",
  "Update check failed: {error}": "Échec de la recherche de mise à jour : {error}",
  "Update failed: {error}": "Échec de la mise à jour : {error}",
  "is available": "est disponible",
  "Install & restart": "Installer et redémarrer",
  Later: "Plus tard",

  // Text-field context menu
  Cut: "Couper",
  Paste: "Coller",
  "Select all": "Tout sélectionner",

  // Export / dump
  "Exporting {table}…": "Export de {table}…",
  "Exported {n} row to {file}": "{n} ligne exportée vers {file}",
  "Exported {n} rows to {file}": "{n} lignes exportées vers {file}",
  "Export failed: {error}": "Échec de l'export : {error}",
  "Dumping {namespace}…": "Dump SQL de {namespace}…",
  "Dump written: {n} row → {file}": "Dump SQL écrit : {n} ligne → {file}",
  "Dump written: {n} rows → {file}": "Dump SQL écrit : {n} lignes → {file}",
  "Dump written: structure only → {file}": "Dump SQL écrit : structure seule → {file}",
  "Dump failed: {error}": "Échec du dump SQL : {error}",
  "Saved {n} row": "{n} ligne enregistrée",
  "Saved {n} rows": "{n} lignes enregistrées",
  "Saved {n} row (result was truncated)": "{n} ligne enregistrée (résultat tronqué)",
  "Saved {n} rows (result was truncated)": "{n} lignes enregistrées (résultat tronqué)",

  // Editor completion (detail of a table suggestion)
  table: "table",
  view: "vue",
} satisfies Record<string, string>;
