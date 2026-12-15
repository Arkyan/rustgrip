/** Structure editor, relation dialog, table operations (drop / empty / rename / create), confirm dialogs, DDL problems. */
export default {
  // ---- Dialogs ----
  OK: "OK",
  "Type {text} to confirm": "Tapez {text} pour confirmer",

  // ---- StructureEditor ----
  "Drop column {names}? Their data will be permanently deleted.": "Supprimer la colonne {names} ? Ses données seront définitivement supprimées.",
  "Drop columns {names}? Their data will be permanently deleted.": "Supprimer les colonnes {names} ? Leurs données seront définitivement supprimées.",
  "Structure updated ({n} statement)": "Structure mise à jour ({n} instruction)",
  "Structure updated ({n} statements)": "Structure mise à jour ({n} instructions)",
  "Loading structure…": "Chargement de la structure…",
  "Add column": "Ajouter une colonne",
  "(SQL expression)": "(expression SQL)",
  Relation: "Relation",
  column_name: "nom_colonne",
  "SQLite can't change a column's type in place": "SQLite ne peut pas modifier le type d'une colonne existante",
  none: "aucune",
  "{name} · on delete {action}": "{name} · à la suppression : {action}",
  "SQLite: only on a column being added": "SQLite : uniquement sur une colonne en cours d'ajout",
  "Add a relation from this column": "Ajouter une relation depuis cette colonne",
  link: "lier",
  "Keep column": "Conserver la colonne",
  "Drop column": "Supprimer la colonne",
  "SQLite can add, drop and rename columns; changing type, NOT NULL or DEFAULT of an existing column needs a table rebuild (not supported yet).":
    "SQLite peut ajouter, supprimer et renommer des colonnes ; modifier le type, NOT NULL ou DEFAULT d'une colonne existante nécessite une reconstruction de la table (pas encore prise en charge).",
  Relations: "Relations",
  "Add relation": "Ajouter une relation",
  "No foreign keys. Use “Add relation” or the link button on a column.":
    "Aucune clé étrangère. Utilisez « Ajouter une relation » ou le bouton « lier » d'une colonne.",
  Keep: "Conserver",
  "Drop relation": "Supprimer la relation",
  "Referenced by": "Référencée par",
  Indexes: "Index",
  "Add index": "Ajouter un index",
  "Drop index": "Supprimer l'index",
  "Columns (in order):": "Colonnes (dans l'ordre) :",
  Unique: "Unique",
  "index name": "nom de l'index",
  "SQL to run ({n})": "SQL à exécuter ({n})",
  "No changes": "Aucune modification",
  Reset: "Réinitialiser",
  "MySQL commits each structure change immediately: if one fails, the ones before it stay applied.":
    "MySQL valide chaque modification de structure immédiatement : si l'une échoue, les précédentes restent appliquées.",

  // ---- RelationDialog ----
  "Types differ ({local} vs {target}): the database may refuse the relation.":
    "Les types diffèrent ({local} et {target}) : la base de données peut refuser la relation.",
  'SET NULL needs "{name}" to accept NULL.': "SET NULL nécessite que « {name} » accepte NULL.",
  'A column named "{name}" already exists.': "Une colonne nommée « {name} » existe déjà.",
  "{column} isn't a primary key: it must at least have a UNIQUE index.":
    "{column} n'est pas une clé primaire : elle doit au moins avoir un index UNIQUE.",
  "New relation": "Nouvelle relation",
  "(this table)": "(cette table)",
  "Existing column": "Colonne existante",
  "New column": "Nouvelle colonne",
  Nullable: "Accepte NULL",
  " · type {type}": " · type {type}",
  "SQLite only accepts relations on columns being added.": "SQLite n'accepte les relations que sur des colonnes en cours d'ajout.",
  References: "Référence",
  "— table —": "— table —",
  "On delete": "À la suppression",
  "On update": "À la mise à jour",
  "Constraint name": "Nom de la contrainte",
  "CASCADE deletes / updates the rows of {table} along with the referenced row; SET NULL empties the column; RESTRICT / NO ACTION refuse the change.":
    "CASCADE supprime / met à jour les lignes de {table} avec la ligne référencée ; SET NULL vide la colonne ; RESTRICT / NO ACTION refusent la modification.",

  // ---- TableOps ----
  "Drop table {table}?": "Supprimer la table {table} ?",
  "The table {table} and all its rows will be {deleted}. Tables referencing it may block the drop.":
    "La table {table} et toutes ses lignes seront {deleted}. Les tables qui la référencent peuvent bloquer la suppression.",
  "permanently deleted": "définitivement supprimées",
  "Drop table": "Supprimer la table",
  "Dropped {table}": "{table} supprimée",
  "Empty {table}?": "Vider {table} ?",
  "Every row of {table} will be deleted; the structure stays.": "Toutes les lignes de {table} seront supprimées ; la structure est conservée.",
  "Delete all rows": "Supprimer toutes les lignes",
  "{table} emptied": "{table} vidée",
  "Rename {table}": "Renommer {table}",
  "New name": "Nouveau nom",
  "Renamed to {name}": "Renommée en {name}",
  "Created {table}": "{table} créée",
  "New table": "Nouvelle table",
  "in {namespace}": "dans {namespace}",
  table_name: "nom_table",
  "Auto-increment": "Auto-incrément",
  Auto: "Auto",
  column: "colonne",
  "Relations and indexes can be added afterwards in the Structure tab.":
    "Les relations et les index peuvent être ajoutés ensuite dans l'onglet Structure.",
  "PK = primary key": "PK = clé primaire",
  "Create table": "Créer la table",

  // ---- ddl.ts problems ----
  "SQLite can't drop the relation {columns} → {table} without rebuilding the table.":
    "SQLite ne peut pas supprimer la relation {columns} → {table} sans reconstruction de la table.",
  "The primary key index can't be dropped from here.": "L'index de clé primaire ne peut pas être supprimé ici.",
  "{name} belongs to a UNIQUE constraint; SQLite can't drop it without rebuilding the table.":
    "{name} appartient à une contrainte UNIQUE ; SQLite ne peut pas le supprimer sans reconstruction de la table.",
  "SQLite can't add a relation to the existing column {columns}: create it on a new column instead.":
    "SQLite ne peut pas ajouter de relation sur la colonne existante {columns} : créez-la plutôt sur une nouvelle colonne.",
  "MySQL / MariaDB (InnoDB) don't support SET DEFAULT on relations.": "MySQL / MariaDB (InnoDB) ne prennent pas en charge SET DEFAULT sur les relations.",
  'ON ... SET NULL needs "{name}" to accept NULL (uncheck Not null).': "ON ... SET NULL nécessite que « {name} » accepte NULL (décochez Non nul).",
  "Give the table a name.": "Donnez un nom à la table.",
  "Add at least one column.": "Ajoutez au moins une colonne.",
  'Column "{name}" appears twice.': "La colonne « {name} » apparaît deux fois.",
  "Only one column can auto-increment.": "Une seule colonne peut être en auto-incrément.",
  'The auto-increment column "{name}" must be the primary key.': "La colonne en auto-incrément « {name} » doit être la clé primaire.",
  "SQLite can't auto-increment a composite primary key.": "SQLite ne peut pas auto-incrémenter une clé primaire composite.",
} satisfies Record<string, string>;
