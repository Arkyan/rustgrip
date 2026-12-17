/** Structure editor, relation dialog, table operations (drop / empty / rename / create), confirm dialogs, DDL problems. */
export default {
  // ---- Dialogs ----
  OK: "OK",
  "Type {text} to confirm": "Geben Sie {text} zur Bestätigung ein",

  // ---- StructureEditor ----
  "Drop column {names}? Their data will be permanently deleted.": "Spalte {names} löschen? Ihre Daten werden endgültig gelöscht.",
  "Drop columns {names}? Their data will be permanently deleted.": "Spalten {names} löschen? Ihre Daten werden endgültig gelöscht.",
  "Structure updated ({n} statement)": "Struktur aktualisiert ({n} Anweisung)",
  "Structure updated ({n} statements)": "Struktur aktualisiert ({n} Anweisungen)",
  "Loading structure…": "Struktur wird geladen…",
  "Add column": "Spalte hinzufügen",
  "(SQL expression)": "(SQL-Ausdruck)",
  Relation: "Beziehung",
  column_name: "spaltenname",
  none: "keine",
  "{name} · on delete {action}": "{name} · beim Löschen: {action}",
  "Add a relation from this column": "Beziehung von dieser Spalte aus hinzufügen",
  link: "verknüpfen",
  "Keep column": "Spalte behalten",
  "Drop column": "Spalte löschen",
  Relations: "Beziehungen",
  "Add relation": "Beziehung hinzufügen",
  "No foreign keys. Use “Add relation” or the link button on a column.":
    "Keine Fremdschlüssel. Verwenden Sie „Beziehung hinzufügen“ oder die Schaltfläche „verknüpfen“ einer Spalte.",
  Keep: "Behalten",
  "Drop relation": "Beziehung löschen",
  "Referenced by": "Referenziert von",
  Indexes: "Indizes",
  "Add index": "Index hinzufügen",
  "Drop index": "Index löschen",
  "Columns (in order):": "Spalten (in Reihenfolge):",
  Unique: "Eindeutig",
  "index name": "Indexname",
  "SQL to run ({n})": "Auszuführendes SQL ({n})",
  "No changes": "Keine Änderungen",
  Reset: "Zurücksetzen",
  "MySQL commits each structure change immediately: if one fails, the ones before it stay applied.":
    "MySQL schreibt jede Strukturänderung sofort fest: Schlägt eine fehl, bleiben die vorherigen erhalten.",

  // ---- RelationDialog ----
  "Types differ ({local} vs {target}): the database may refuse the relation.":
    "Die Typen unterscheiden sich ({local} / {target}): Die Datenbank lehnt die Beziehung möglicherweise ab.",
  'SET NULL needs "{name}" to accept NULL.': "SET NULL erfordert, dass „{name}“ NULL zulässt.",
  'A column named "{name}" already exists.': "Eine Spalte namens „{name}“ existiert bereits.",
  "{column} isn't a primary key: it must at least have a UNIQUE index.":
    "{column} ist kein Primärschlüssel: Die Spalte braucht mindestens einen UNIQUE-Index.",
  "New relation": "Neue Beziehung",
  "(this table)": "(diese Tabelle)",
  "Existing column": "Vorhandene Spalte",
  "New column": "Neue Spalte",
  Nullable: "NULL erlaubt",
  " · type {type}": " · Typ {type}",
  References: "Verweist auf",
  "— table —": "— Tabelle —",
  "On delete": "Beim Löschen",
  "On update": "Beim Aktualisieren",
  "Constraint name": "Constraint-Name",
  "CASCADE deletes / updates the rows of {table} along with the referenced row; SET NULL empties the column; RESTRICT / NO ACTION refuse the change.":
    "CASCADE löscht / aktualisiert die Zeilen von {table} zusammen mit der referenzierten Zeile; SET NULL leert die Spalte; RESTRICT / NO ACTION lehnen die Änderung ab.",

  // ---- TableOps ----
  "Drop table {table}?": "Tabelle {table} löschen?",
  "The table {table} and all its rows will be {deleted}. Tables referencing it may block the drop.":
    "Die Tabelle {table} und alle ihre Zeilen werden {deleted}. Tabellen, die auf sie verweisen, können das Löschen verhindern.",
  "permanently deleted": "endgültig gelöscht",
  "Drop table": "Tabelle löschen",
  "Dropped {table}": "{table} gelöscht",
  "Empty {table}?": "{table} leeren?",
  "Every row of {table} will be deleted; the structure stays.": "Alle Zeilen von {table} werden gelöscht; die Struktur bleibt erhalten.",
  "Delete all rows": "Alle Zeilen löschen",
  "{table} emptied": "{table} geleert",
  "Rename {table}": "{table} umbenennen",
  "New name": "Neuer Name",
  "Renamed to {name}": "Umbenannt in {name}",
  "Created {table}": "{table} erstellt",
  "New table": "Neue Tabelle",
  "in {namespace}": "in {namespace}",
  table_name: "tabellenname",
  "Auto-increment": "Auto-Inkrement",
  Auto: "Auto",
  column: "Spalte",
  "Relations and indexes can be added afterwards in the Structure tab.":
    "Beziehungen und Indizes können anschließend im Tab „Struktur“ hinzugefügt werden.",
  "PK = primary key": "PK = Primärschlüssel",
  "Create table": "Tabelle erstellen",

  // ---- ddl.ts problems ----
  "SQLite can't drop the relation {columns} → {table} without rebuilding the table.":
    "SQLite kann die Beziehung {columns} → {table} nicht löschen, ohne die Tabelle neu aufzubauen.",
  "The primary key index can't be dropped from here.": "Der Primärschlüsselindex kann hier nicht gelöscht werden.",
  "{name} belongs to a UNIQUE constraint; SQLite can't drop it without rebuilding the table.":
    "{name} gehört zu einem UNIQUE-Constraint; SQLite kann ihn nicht löschen, ohne die Tabelle neu aufzubauen.",
  "SQLite can't add a relation to the existing column {columns}: create it on a new column instead.":
    "SQLite kann keine Beziehung auf der vorhandenen Spalte {columns} hinzufügen: Erstellen Sie sie stattdessen auf einer neuen Spalte.",
  "MySQL / MariaDB (InnoDB) don't support SET DEFAULT on relations.": "MySQL / MariaDB (InnoDB) unterstützen SET DEFAULT bei Beziehungen nicht.",
  'ON ... SET NULL needs "{name}" to accept NULL (uncheck Not null).': "ON ... SET NULL erfordert, dass „{name}“ NULL zulässt („Nicht NULL“ abwählen).",
  "Give the table a name.": "Geben Sie der Tabelle einen Namen.",
  "Add at least one column.": "Fügen Sie mindestens eine Spalte hinzu.",
  'Column "{name}" appears twice.': "Die Spalte „{name}“ kommt zweimal vor.",
  "Only one column can auto-increment.": "Nur eine Spalte kann Auto-Inkrement haben.",
  'The auto-increment column "{name}" must be the primary key.': "Die Auto-Inkrement-Spalte „{name}“ muss der Primärschlüssel sein.",
  "SQLite can't auto-increment a composite primary key.": "SQLite kann keinen zusammengesetzten Primärschlüssel automatisch inkrementieren.",
} satisfies Record<string, string>;
